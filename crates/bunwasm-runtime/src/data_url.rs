//! Modules from `data:` URLs: the address is the name of the module and holds its text.
//!
//! Reading the address is upstream's (`bun_resolver::data_url`). The module loader and the workers
//! take the text from here.

use bun_resolver::data_url::DataURL;

use crate::data::{NativeError, NativeResult, Val};
use crate::transpiler::Loader;

const SCHEME: &str = "data:";

pub fn is_data_url(name: &str) -> bool {
    name.starts_with(SCHEME)
}

/// Whether the address has the comma that its text follows.
pub(crate) fn is_valid(url: &str) -> bool {
    DataURL::parse_without_check(url.as_bytes()).is_ok()
}

fn decode(url: &str) -> Result<Vec<u8>, NativeError> {
    let failed = |reason: &str, step: &str| {
        crate::modules::build_error(&format!("{reason} {step} \"{url}\""), "")
    };
    DataURL::parse_without_check(url.as_bytes())
        .map_err(|error| failed(error.name(), "parsing data url"))?
        .decode_data()
        .map_err(|error| failed(error.name(), "decoding data"))
}

/// The bytes of a module: a file, or the text in a `data:` URL.
pub(crate) fn read_module(path: &str) -> Result<Vec<u8>, NativeError> {
    if is_data_url(path) {
        return decode(path);
    }
    std::fs::read(path).map_err(|error| crate::natives::io_error(error, "open", Some(path)))
}

/// [`read_module`] of an address, as text. The error is a message.
pub fn text(url: &str) -> Result<String, String> {
    let bytes = decode(url).map_err(|error| error.message)?;
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

/// The code of a worker that starts from an address. Bun runs it whatever the address ends with.
pub(crate) fn worker_text(url: &str) -> NativeResult {
    if !is_valid(url) {
        return Err(NativeError::error(format!(
            "error: {}",
            invalid(url, "bun:main")
        )));
    }
    text(url).map(Val::from).map_err(NativeError::syntax_error)
}

pub(crate) fn invalid(url: &str, from: &str) -> String {
    format!("Cannot resolve invalid data URL '{url}' from '{from}'")
}

/// An address that holds `code`.
pub fn javascript(code: &str) -> String {
    let encoded: String = url::form_urlencoded::byte_serialize(code.as_bytes()).collect();
    format!("{SCHEME}text/javascript,{}", encoded.replace('+', "%20"))
}

/// What follows the last dot of the last part of an address. Bun looks at the address as if it were a
/// path, so a dot in the code counts too.
fn extension(url: &str) -> Option<&str> {
    let name = url.rsplit_once('/').map_or(url, |(_, name)| name);
    name.rsplit_once('.').map(|(_, extension)| extension)
}

/// How to read the text. As in Bun, the MIME type has no say.
pub(crate) fn loader(url: &str) -> Loader {
    extension(url)
        .and_then(Loader::from_extension)
        .unwrap_or(Loader::Tsx)
}

/// An `import` of such an address gives the address itself, as that of a picture gives its path.
pub(crate) fn is_imported_as_address(url: &str) -> bool {
    is_data_url(url) && extension(url).is_some_and(|name| Loader::from_extension(name).is_none())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn text(url: &str) -> String {
        String::from_utf8(read_module(url).unwrap()).unwrap()
    }

    #[test]
    fn text_is_percent_encoded_or_base64() {
        assert_eq!(text("data:text/javascript,a%20%3D%201"), "a = 1");
        assert_eq!(text("data:text/javascript,%zz?b#c%"), "%zz?b#c%");
        assert_eq!(text("data:,"), "");
        assert_eq!(text(&javascript("a = '+ %20';\n")), "a = '+ %20';\n");
        assert_eq!(text("data:text/javascript;base64,YSA9IDE="), "a = 1");
        assert_eq!(text("data:;charset=utf-8;base64,YSA9IDE%3D"), "a = 1");
    }

    #[test]
    fn a_malformed_address_says_what_is_wrong() {
        for body in ["@@", "MQ", "YSA9 IDE="] {
            let url = format!("data:text/javascript;base64,{body}");
            let error = read_module(&url).unwrap_err();
            let expected = format!("Base64DecodeError decoding data \"{url}\"");
            assert_eq!(error.message, expected);
        }
        let error = worker_text("data:text/javascript;base64,@@").unwrap_err();
        assert_eq!(error.kind, crate::data::ErrorKind::SyntaxError);
        assert!(worker_text("data:text/javascript").is_err());
        assert!(!is_valid("data:text/javascript"));
        assert!(is_valid("data:,"));
    }

    #[test]
    fn the_loader_follows_the_text_after_the_last_dot() {
        assert_eq!(loader("data:application/json,{}"), Loader::Tsx);
        assert_eq!(loader("data:text/javascript,1//a.json"), Loader::Json);
        assert_eq!(loader("data:text/javascript,a.b"), Loader::Tsx);
        assert_eq!(loader("data:a.json/b,1"), Loader::Tsx);
        assert!(is_imported_as_address("data:text/javascript,a.b()"));
        assert!(!is_imported_as_address("data:text/javascript,a()"));
        assert!(!is_imported_as_address("data:text/javascript,1//a.ts"));
        assert!(!is_imported_as_address("/a.b"));
    }
}

//! Process-local import requests, and names for the modules whose loader an import chose.
use std::collections::HashMap;

use crate::data::NativeError;
use crate::resolve::{Kind, Resolved};
use crate::transpiler::Loader;
use crate::{State, data_url, modules};

const REQUEST: &str = "bunwasm:request:";
const TYPED: &str = "bunwasm:typed:";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum ImportMode {
    Inferred,
    /// Its `type` attribute names the loader.
    As(Loader),
}

impl ImportMode {
    /// The mode that the page side names.
    pub fn named(name: &str) -> Option<Self> {
        if name == "inferred" {
            return Some(Self::Inferred);
        }
        Loader::named(name).map(Self::As)
    }

    /// The loader, where the module needs a name of its own for it.
    fn chosen(self, path: &str) -> Option<Loader> {
        let loader = match self {
            Self::Inferred => {
                return data_url::is_imported_as_address(path).then_some(Loader::File);
            }
            Self::As(Loader::Text) => return Some(Loader::Text),
            Self::As(loader) => loader,
        };
        // A file is read as its name says.
        if !data_url::is_data_url(path) {
            return None;
        }
        let inferred = data_url::loader(path);
        let is_same = loader == inferred || loader.is_code() && inferred.is_code();
        (!is_same).then_some(loader)
    }
}

pub struct ImportRequest<'a> {
    pub specifier: &'a str,
    pub mode: ImportMode,
}

pub struct RequestToken(String);
impl RequestToken {
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

pub struct ModuleName(String);
impl ModuleName {
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

pub type InternImport<'a> = dyn for<'s> FnMut(ImportRequest<'s>) -> RequestToken + 'a;

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub(crate) struct TypedModule {
    pub(crate) path: String,
    pub(crate) loader: Loader,
}

#[derive(Default)]
pub(crate) struct ImportRequests {
    requests: HashMap<(String, ImportMode), String>,
    tokens: HashMap<String, (String, ImportMode)>,
    names: HashMap<TypedModule, String>,
    modules: HashMap<String, TypedModule>,
}

impl State {
    pub fn intern_import_request(&self, request: ImportRequest<'_>) -> RequestToken {
        let key = (request.specifier.to_owned(), request.mode);
        let mut table = self.import_requests.borrow_mut();
        if let Some(token) = table.requests.get(&key) {
            return RequestToken(token.clone());
        }
        let token = format!("{REQUEST}{}", table.requests.len());
        table.tokens.insert(token.clone(), key.clone());
        table.requests.insert(key, token.clone());
        RequestToken(token)
    }

    pub fn module_path(&self, name: &str) -> String {
        self.typed_module(name)
            .map_or_else(|| name.to_owned(), |module| module.path)
    }

    pub(crate) fn typed_module(&self, name: &str) -> Option<TypedModule> {
        self.import_requests.borrow().modules.get(name).cloned()
    }

    pub fn resolve_module_name(
        &self,
        specifier: &str,
        referrer: &str,
    ) -> Result<ModuleName, NativeError> {
        let table = self.import_requests.borrow();
        if table.modules.contains_key(specifier) {
            return Ok(ModuleName(specifier.to_owned()));
        }
        let request = table.tokens.get(specifier).cloned();
        drop(table);
        if let Some((specifier, mode)) = request {
            return self.resolve_import(
                ImportRequest {
                    specifier: &specifier,
                    mode,
                },
                referrer,
            );
        }
        if specifier.starts_with(REQUEST) || specifier.starts_with(TYPED) {
            return Err(NativeError::type_error("Unknown process import identity"));
        }
        self.resolve_physical_import(specifier, referrer, ImportMode::Inferred)
    }

    pub fn resolve_import(
        &self,
        request: ImportRequest<'_>,
        referrer: &str,
    ) -> Result<ModuleName, NativeError> {
        if request.mode == ImportMode::Inferred {
            return self.resolve_module_name(request.specifier, referrer);
        }
        self.resolve_physical_import(request.specifier, referrer, request.mode)
    }

    fn resolve_physical_import(
        &self,
        specifier: &str,
        referrer: &str,
        mode: ImportMode,
    ) -> Result<ModuleName, NativeError> {
        let path = self.module_path(referrer);
        let from = if path.is_empty() || self.is_builtin_name(&path) {
            format!("{}/", self.cwd())
        } else {
            path
        };
        let resolved = self
            .resolver
            .resolve(specifier, &from, Kind::Import)
            .map_err(|message| {
                modules::resolve_error(
                    &message,
                    specifier,
                    &from,
                    Kind::Import,
                    self.resolver.notes(),
                )
            })?;
        let path = match resolved {
            Resolved::Builtin(name) if mode != ImportMode::As(Loader::Text) => {
                return Ok(ModuleName(name));
            }
            Resolved::Builtin(_) => {
                return Err(NativeError::type_error("Text imports require a file")
                    .prop("specifier", specifier)
                    .prop("referrer", from));
            }
            Resolved::File(path) => path,
        };
        let Some(loader) = mode.chosen(&path) else {
            return Ok(ModuleName(path));
        };
        let module = TypedModule { path, loader };
        let mut table = self.import_requests.borrow_mut();
        if let Some(name) = table.names.get(&module) {
            return Ok(ModuleName(name.clone()));
        }
        let name = format!("{TYPED}{}", table.names.len());
        table.modules.insert(name.clone(), module.clone());
        table.names.insert(module, name.clone());
        Ok(ModuleName(name))
    }
}

impl TypedModule {
    /// The ES module for a loader that gives one text.
    pub(crate) fn text_source(&self) -> Result<Option<String>, NativeError> {
        let json = |text: &str| serde_json::to_string(text).unwrap();
        match self.loader {
            Loader::Text => {
                let bytes = data_url::read_module(&self.path)?;
                let text = json(&String::from_utf8_lossy(&bytes));
                Ok(Some(format!("export default {text};")))
            }
            Loader::File => Ok(Some(format!(
                "export const __esModule = true; export default {};",
                json(&self.path)
            ))),
            _ => Ok(None),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::data::{ErrorKind, Val};
    use std::sync::atomic::{AtomicUsize, Ordering};
    static NEXT: AtomicUsize = AtomicUsize::new(0);

    struct Files(std::path::PathBuf);
    impl Files {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!(
                "bun-wasm-import-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            ));
            std::fs::create_dir_all(path.join("a")).unwrap();
            std::fs::create_dir_all(path.join("b")).unwrap();
            std::fs::write(path.join("a/page.html"), "\u{feff}#!data\nhéllo 🌍\n").unwrap();
            std::fs::write(path.join("b/page.html"), "different").unwrap();
            Self(path)
        }
        fn entry(&self, directory: &str) -> String {
            self.0
                .join(directory)
                .join("index.mjs")
                .to_string_lossy()
                .into_owned()
        }
    }
    impl Drop for Files {
        fn drop(&mut self) {
            std::fs::remove_dir_all(&self.0).unwrap();
        }
    }
    fn state() -> State {
        State::new(Vec::new(), Box::new(crate::PassthroughTranspiler))
    }

    #[test]
    fn tokens_resolve_per_physical_referrer_and_names_are_idempotent() {
        let files = Files::new();
        let state = state();
        let request = || ImportRequest {
            specifier: "./page.html",
            mode: ImportMode::As(Loader::Text),
        };
        let token = state.intern_import_request(request());
        assert_eq!(
            token.as_str(),
            state.intern_import_request(request()).as_str()
        );
        let a = state
            .resolve_module_name(token.as_str(), &files.entry("a"))
            .unwrap();
        let b = state
            .resolve_module_name(token.as_str(), &files.entry("b"))
            .unwrap();
        assert_ne!(a.as_str(), b.as_str());
        assert_eq!(
            a.as_str(),
            state
                .resolve_module_name(a.as_str(), &files.entry("b"))
                .unwrap()
                .as_str()
        );
        let alias = state
            .resolve_import(
                ImportRequest {
                    specifier: "../a/page.html",
                    mode: ImportMode::As(Loader::Text),
                },
                &files.entry("b"),
            )
            .unwrap();
        assert_eq!(a.as_str(), alias.as_str());
        let ordinary = state
            .resolve_module_name("./page.html", &files.entry("a"))
            .unwrap();
        assert_ne!(ordinary.as_str(), a.as_str());
        assert_eq!(state.module_path(a.as_str()), ordinary.as_str());
    }

    #[test]
    fn text_bypasses_default_source_cache_and_preserves_file_data() {
        let files = Files::new();
        let state = state();
        let name = state
            .resolve_import(
                ImportRequest {
                    specifier: "./page.html",
                    mode: ImportMode::As(Loader::Text),
                },
                &files.entry("a"),
            )
            .unwrap();
        let physical = state.module_path(name.as_str());
        assert_eq!(
            state.load_source(&physical).unwrap().1,
            modules::Format::Html
        );
        let (source, format) = state.load_source(name.as_str()).unwrap();
        assert_eq!(format, modules::Format::Esm);
        assert_eq!(
            &*source,
            format!(
                "export default {};",
                serde_json::to_string("\u{feff}#!data\nhéllo 🌍\n").unwrap()
            )
        );
        assert_eq!(
            state.load_source(&physical).unwrap().1,
            modules::Format::Html
        );
    }

    #[test]
    fn resolution_errors_keep_original_request_and_physical_referrer() {
        let files = Files::new();
        let state = state();
        let from = files.entry("a");
        let token = state.intern_import_request(ImportRequest {
            specifier: "./absent.html",
            mode: ImportMode::As(Loader::Text),
        });
        let error = state
            .resolve_module_name(token.as_str(), &from)
            .err()
            .unwrap();
        assert_eq!(error.name.as_deref(), Some("ResolveMessage"));
        for (key, value) in [
            ("code", "ERR_MODULE_NOT_FOUND"),
            ("specifier", "./absent.html"),
            ("referrer", &from),
        ] {
            assert!(error.props.contains(&(key.to_owned(), Val::from(value))));
        }
        assert_eq!(
            state
                .resolve_import(
                    ImportRequest {
                        specifier: "node:fs",
                        mode: ImportMode::As(Loader::Text)
                    },
                    &from
                )
                .err()
                .unwrap()
                .kind,
            ErrorKind::TypeError
        );
        assert!(
            state
                .resolve_module_name("bunwasm:request:unknown", &from)
                .is_err()
        );
        assert!(
            state
                .resolve_module_name("bunwasm:typed:unknown", &from)
                .is_err()
        );
    }

    #[test]
    fn an_address_is_code_unless_its_end_or_its_import_says_otherwise() {
        let state = state();
        let load = |specifier: &str, mode: ImportMode| {
            let request = ImportRequest { specifier, mode };
            let name = state.resolve_import(request, "/a/entry.mjs").unwrap();
            let (source, format) = state.load_source(name.as_str()).unwrap();
            (name.0, source.to_string(), format)
        };
        let code = "data:application/json,export default 1//.js";
        let (name, source, format) = load(code, ImportMode::Inferred);
        assert_eq!((name.as_str(), &*source), (code, "export default 1//.js"));
        assert_eq!(format, modules::Format::Esm);
        assert_eq!(load(code, ImportMode::As(Loader::Js)).0, code);

        let address = "data:text/javascript,console.log(1)";
        let (_, source, _) = load(address, ImportMode::Inferred);
        assert_eq!(
            source,
            format!("export const __esModule = true; export default \"{address}\";")
        );
        let as_code = ImportMode::As(Loader::Ts);
        assert_eq!(as_code.chosen(address), None);

        let data = "data:application/json,{\"a\":1}";
        let (name, source, format) = load(data, ImportMode::As(Loader::Json));
        assert_ne!(name, data);
        assert_eq!((&*source, format), ("{\"a\":1}", modules::Format::Json));
        assert_eq!(
            load(data, ImportMode::As(Loader::Text)).1,
            r#"export default "{\"a\":1}";"#
        );
    }
}

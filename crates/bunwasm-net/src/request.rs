//! One HTTP request that never waits, from its connection to the end of the answer's body.
//!
//! Servers on this computer are asked directly. Everything else goes through [`SERVICE`], because
//! a browser reaches other computers only with its own `fetch`. The service takes the same HTTP
//! with a whole URL as its target, as a proxy does, and has followed redirects and unpacked the
//! body when it answers.
use std::time::{Duration, Instant};

use bunwasm_process::Watch;
use serde::{Deserialize, Serialize};
use url::Url;

use crate::address::{fits_name_server, is_this_computer};
use crate::body::{Body, Dry, Head, Input, MOST_HEAD, Malformed};
use crate::failure::Failure;
use crate::place::{Place, Places};
use crate::socket::Stream;
use crate::{AGAIN, BADF, ERROR, LATER};

/// The socket of the page's service.
pub const SERVICE: &str = "/run/bun/fetch.sock";

/// What a request says to the service, and the service about its answer.
mod service {
    pub const REDIRECT: &str = "x-fetch-redirect";
    pub const CREDENTIALS: &str = "x-fetch-credentials";
    /// Where the answer came from, when that isn't where the request went.
    pub const URL: &str = "x-fetch-url";
    pub const REDIRECTED: &str = "x-fetch-redirected";
    /// A [`crate::failure::Failure`] as JSON instead of an answer.
    pub const FAILURE: &str = "x-fetch-failure";
    const PREFIX: &str = "x-fetch-";
    /// Names that belong to this program and the service, and that no script can set.
    pub fn is_reserved(name: &str) -> bool {
        let start = name.get(..PREFIX.len());
        start.is_some_and(|start| start.eq_ignore_ascii_case(PREFIX))
    }
    /// Names that a head has only on the way from the service.
    pub fn is_own(name: &str) -> bool {
        is_reserved(name) || name == "transfer-encoding" || name == "connection"
    }
}

const MOST_REDIRECTS: usize = 20;
/// A caller has to wait while so much of the body is not sent.
const MOST_UNSENT: usize = 256 * 1024;
/// How long a request waits for other connections to go when the system has no room for its own.
const LONGEST_WAIT_FOR_ROOM: Duration = Duration::from_secs(5);
/// How much of a body [`Request::take_in`] takes in one call: so many pieces.
const PIECES: usize = 4;
const PIECE_BYTES: usize = 64 * 1024;

#[derive(Deserialize)]
struct Meta {
    #[serde(default = "get")]
    method: String,
    url: String,
    #[serde(default)]
    headers: Vec<(String, String)>,
    #[serde(default)]
    redirect: Redirect,
    #[serde(default, rename = "credentialPolicy")]
    credentials: Option<String>,
}

fn get() -> String {
    "GET".to_owned()
}

#[derive(Clone, Copy, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Redirect {
    #[default]
    Follow,
    Manual,
    Error,
}

impl Redirect {
    fn name(self) -> &'static str {
        match self {
            Redirect::Follow => "follow",
            Redirect::Manual => "manual",
            Redirect::Error => "error",
        }
    }
}

/// What the scripts hear of an answer.
#[derive(Serialize)]
struct Answer<'a> {
    status: u16,
    #[serde(rename = "statusText")]
    status_text: &'a str,
    url: &'a str,
    redirected: bool,
    /// How the body is still packed.
    #[serde(rename = "bodyEncoding", skip_serializing_if = "Option::is_none")]
    body_encoding: Option<&'a str>,
    headers: &'a [(String, String)],
}

/// The body of a request.
pub enum Upload {
    /// All of it. Empty for a request that has none.
    Whole(Vec<u8>),
    /// It comes with [`Request::write`] until [`Request::end`].
    Written,
}

/// How a written body is framed, and how much has come.
#[derive(Default)]
struct Written {
    declared: Option<u64>,
    bytes: u64,
    ended: bool,
}

impl Written {
    /// Bun's words. The bytes are those until the chunk that was too much, or all.
    fn mismatch(&self, declared: u64) -> Failure {
        let bytes = self.bytes;
        let message = format!(
            "Request body of {bytes} bytes does not match the Content-Length of {declared}"
        );
        Failure::new("Error", message, Some("ERR_HTTP_CONTENT_LENGTH_MISMATCH"))
    }
}

enum Content {
    None,
    Whole(Vec<u8>),
    Written(Written),
}

struct Response {
    /// An [`Answer`] as JSON.
    head: Vec<u8>,
    body: Body,
}

pub struct Request {
    method: String,
    /// The first one, for messages.
    requested: Url,
    url: Url,
    headers: Vec<(String, String)>,
    content: Content,
    redirect: Redirect,
    credentials: Option<String>,
    redirects: usize,
    places: Places,
    /// From the first connection until nothing more goes out or comes in.
    place: Option<Place>,
    stream: Stream,
    /// Whether `stream` is a connection for this URL, or was one.
    is_dialled: bool,
    /// Since when the system has no room for the connection.
    without_room: Option<Instant>,
    service: String,
    /// Whether the page's service answers instead of the server itself.
    is_relayed: bool,
    unsent: Vec<u8>,
    sent: usize,
    input: Input,
    /// What came in before the answer.
    before: usize,
    response: Option<Response>,
    /// The part of the body that was taken in before anybody asked for it.
    kept: Input,
    /// Whether somebody waits for the body and will read it.
    is_awaited: bool,
    failure: Option<Failure>,
}

/// Why a step does not go on.
enum Stop {
    Again,
    /// Nothing tells when it can go on.
    Later,
    Failed(Failure),
}

fn explained(text: &str) -> String {
    format!("{text}. For more information, pass `verbose: true` in the second argument to fetch()")
}

fn closed() -> Stop {
    let message = explained("ECONNRESET: The socket connection was closed unexpectedly");
    Stop::Failed(Failure::type_error(message, "ECONNRESET"))
}

impl Request {
    /// Checks what can be checked. It sets out when there is a place for it and somebody asks for the
    /// answer, and other failures show with that.
    pub fn new(
        meta: &[u8],
        upload: Upload,
        service: &str,
        places: &Places,
    ) -> Result<Request, Failure> {
        let meta: Meta = serde_json::from_slice(meta).map_err(|error| {
            let message = format!("invalid fetch request: {error}");
            Failure::type_error(message, "ERR_INVALID_ARG_TYPE")
        })?;
        let invalid_url = || Failure::type_error("fetch() URL is invalid", "ERR_INVALID_URL");
        let url = Url::parse(&meta.url).map_err(|_| invalid_url())?;
        if !matches!(url.scheme(), "http" | "https") {
            let message = "protocol must be http:, https: or s3:";
            return Err(Failure::type_error(message, "ERR_INVALID_ARG_VALUE"));
        }
        if url.host_str().is_none() {
            return Err(invalid_url());
        }
        let method = meta.method.to_ascii_uppercase();
        if method.is_empty() || !method.bytes().all(is_token) {
            let message = format!("'{}' is not a valid HTTP method.", meta.method);
            return Err(Failure::type_error(message, "ERR_INVALID_ARG_VALUE"));
        }
        meta.headers.iter().try_for_each(check_header)?;
        let mut headers = meta.headers;
        let has_no_body = matches!(method.as_str(), "GET" | "HEAD");
        let content = match upload {
            _ if has_no_body => Content::None,
            Upload::Whole(bytes) => Content::Whole(bytes),
            Upload::Written => Content::Written(Written {
                declared: declared(&headers),
                ..Written::default()
            }),
        };
        // How the body is framed is known here better.
        let is_kept = matches!(&content, Content::Written(body) if body.declared.is_some());
        drop_headers(&mut headers, &["transfer-encoding"]);
        if !is_kept {
            drop_headers(&mut headers, &["content-length"]);
        }
        let mut request = Request {
            method,
            requested: url.clone(),
            url,
            headers,
            content,
            redirect: meta.redirect,
            credentials: meta.credentials,
            redirects: 0,
            places: places.clone(),
            place: None,
            stream: Stream::closed(),
            is_dialled: false,
            without_room: None,
            service: service.to_owned(),
            is_relayed: false,
            unsent: Vec::new(),
            sent: 0,
            input: Input::default(),
            before: 0,
            response: None,
            kept: Input::default(),
            is_awaited: false,
            failure: None,
        };
        request.prepare();
        Ok(request)
    }

    fn is_for_packages(&self) -> bool {
        self.credentials.as_deref() == Some("package")
    }

    /// Everything for a new connection to where the URL leads.
    fn prepare(&mut self) {
        let host = self.url.host_str().unwrap_or_default();
        self.is_relayed = self.url.scheme() != "http" || !is_this_computer(host);
        self.stream = Stream::closed();
        self.is_dialled = false;
        self.without_room = None;
        self.input = Input::default();
        self.before = 0;
        self.unsent = self.head();
        self.sent = 0;
        if let Content::Whole(bytes) = &self.content {
            self.unsent.extend_from_slice(bytes);
        }
    }

    fn dial(&self) -> Stream {
        let host = self.url.host_str().unwrap_or_default();
        // The page can't tell why a name leads nowhere. The lookup can when nobody could ask for it.
        if self.is_relayed && fits_name_server(host) {
            return Stream::connect_path(&self.service);
        }
        Stream::connect(host, self.url.port().unwrap_or(80))
    }

    fn head(&self) -> Vec<u8> {
        let has = |name: &str| self.headers.iter().any(|(each, _)| is_same(each, name));
        let mut own: Vec<(&str, String)> = Vec::new();
        if !has("connection") {
            own.push(("Connection", "keep-alive".into()));
        }
        if !has("host") {
            own.push(("Host", host_and_port(&self.url)));
        }
        match &self.content {
            Content::None => {}
            Content::Whole(bytes) => own.push(("Content-Length", bytes.len().to_string())),
            Content::Written(body) if body.declared.is_some() => {}
            Content::Written(_) => own.push(("Transfer-Encoding", "chunked".into())),
        }
        if self.is_relayed {
            own.push((service::REDIRECT, self.redirect.name().into()));
            let credentials = self.credentials.iter();
            own.extend(credentials.map(|policy| (service::CREDENTIALS, policy.clone())));
        }
        let mut bytes = format!("{} {} HTTP/1.1\r\n", self.method, self.target()).into_bytes();
        let given = self.headers.iter().map(|(name, value)| (&**name, &**value));
        let given = given.filter(|(name, _)| !(self.is_relayed && service::is_reserved(name)));
        for (name, value) in own
            .iter()
            .map(|(name, value)| (*name, &**value))
            .chain(given)
        {
            bytes.extend_from_slice(name.as_bytes());
            bytes.extend_from_slice(b": ");
            // One byte for each character, as `check_header` has made sure.
            bytes.extend(value.chars().map(|char| char as u8));
            bytes.extend_from_slice(b"\r\n");
        }
        bytes.extend_from_slice(b"\r\n");
        bytes
    }

    /// A fragment is never sent.
    fn target(&self) -> String {
        if self.is_relayed {
            let mut whole = self.url.clone();
            whole.set_fragment(None);
            return whole.into();
        }
        let query = self.url.query().map(|query| format!("?{query}"));
        format!("{}{}", self.url.path(), query.unwrap_or_default())
    }

    /// Goes on as far as it can without waiting, and answers what to say while there is no answer.
    fn advance(&mut self) -> i32 {
        while self.response.is_none() && self.failure.is_none() {
            match self.step() {
                Ok(()) => {}
                Err(Stop::Again) => return AGAIN,
                Err(Stop::Later) => return LATER,
                Err(Stop::Failed(failure)) => self.fail(failure),
            }
        }
        if self.failure.is_none() {
            self.send();
        }
        AGAIN
    }

    fn fail(&mut self, failure: Failure) {
        self.failure = Some(failure);
        self.stop();
    }

    /// Nothing more goes out or comes in.
    fn stop(&mut self) {
        self.take_no_more();
        self.stream.close();
        self.is_dialled = true;
        self.place = None;
        self.unsent = Vec::new();
        self.sent = 0;
    }

    fn step(&mut self) -> Result<(), Stop> {
        if self.place.is_none() {
            self.place = Some(self.places.take().ok_or(Stop::Again)?);
        }
        if !self.is_dialled {
            self.stream = self.dial();
            self.is_dialled = true;
        }
        match self.stream.open().map(|_| ()) {
            Ok(()) => {}
            Err(AGAIN) => return Err(Stop::Again),
            Err(_) if self.stream.is_crowded() || self.may_wait_for_room() => {
                self.is_dialled = false;
                return Err(Stop::Later);
            }
            Err(_) => return Err(Stop::Failed(self.unreachable())),
        }
        self.send();
        match self.input.fill(&mut self.stream) {
            Ok(0) => return Err(closed()),
            Ok(count) => self.before += count,
            Err(AGAIN) => return Err(Stop::Again),
            Err(_) => return Err(closed()),
        }
        while let Some(head) = Head::take(&mut self.input).map_err(|why| self.malformed(why))? {
            // Hints that come before the answer.
            if matches!(head.status, 100 | 102..=199) {
                continue;
            }
            return self.answered(head);
        }
        if self.before > MOST_HEAD {
            return Err(Stop::Failed(
                self.failed_to_fetch("ResponseHeadersTooLarge"),
            ));
        }
        // If more is there already, the next wait ends at once, and others have had a turn before.
        Err(Stop::Again)
    }

    fn may_wait_for_room(&mut self) -> bool {
        self.stream.has_no_room()
            && self.without_room.get_or_insert_with(Instant::now).elapsed() < LONGEST_WAIT_FOR_ROOM
    }

    /// Bun's words for a connection that did not come about.
    fn unreachable(&self) -> Failure {
        let failure = self.stream.failure();
        if let Some(failure) = failure
            && failure.syscall.as_deref() == Some("getaddrinfo")
        {
            let name = "TypeError".to_owned();
            return Failure {
                name,
                ..failure.clone()
            };
        }
        let code = failure.and_then(|failure| failure.code.as_deref());
        let code = code.unwrap_or("ECONNREFUSED");
        let message = "Unable to connect. Is the computer able to access the url?";
        Failure::type_error(format!("{code}: {message}"), code)
    }

    fn malformed(&self, why: Malformed) -> Stop {
        let code = match why {
            Malformed::Protocol => return closed(),
            Malformed::Header => "Malformed_HTTP_Response",
            Malformed::ContentLength => "InvalidContentLength",
        };
        Stop::Failed(self.failed_to_fetch(code))
    }

    fn failed_to_fetch(&self, code: &str) -> Failure {
        let message = explained(&format!("{code} fetching \"{}\"", self.requested));
        Failure::type_error(message, code)
    }

    /// Sends what fits. When the server takes no more, its answer says why.
    fn send(&mut self) {
        if !self.is_dialled {
            return;
        }
        while self.sent < self.unsent.len() {
            match self.stream.write(&self.unsent[self.sent..]) {
                Ok(count) => self.sent += count,
                Err(AGAIN) => return,
                Err(_) => {
                    self.take_no_more();
                    break;
                }
            }
        }
        self.unsent.clear();
        self.sent = 0;
    }

    fn take_no_more(&mut self) {
        if let Content::Written(body) = &mut self.content {
            body.ended = true;
        }
    }

    fn answered(&mut self, head: Head) -> Result<(), Stop> {
        if self.is_relayed
            && let Some(failure) = head.header(service::FAILURE)
        {
            let failure = serde_json::from_str(failure);
            return Err(Stop::Failed(failure.unwrap_or_else(|_| {
                Failure::type_error("Failed to fetch", "FetchError")
            })));
        }
        if !matches!(head.status, 301 | 302 | 303 | 307 | 308) {
            return self.respond(head);
        }
        match (self.redirect, head.header("location")) {
            // Bun refuses these also when they don't say where to go.
            (Redirect::Error, _) => Err(Stop::Failed(self.failed_to_fetch("UnexpectedRedirect"))),
            (Redirect::Follow, Some(location)) => {
                // Only a 303 drops the body, which nobody can send a second time.
                if matches!(self.content, Content::Written(_)) && head.status != 303 {
                    let message =
                        "Request body is a ReadableStream and cannot be replayed for this redirect";
                    return Err(Stop::Failed(Failure::new("TypeError", message, None)));
                }
                let next = self.redirected(location)?;
                self.follow(head.status, next);
                Ok(())
            }
            _ => self.respond(head),
        }
    }

    /// Where an answer sends this request, if it may go there.
    fn redirected(&self, location: &str) -> Result<Url, Stop> {
        let mut next = self.url.join(location).map_err(|_| {
            let message = "RedirectURLInvalid: Redirect URL in Location header is invalid.";
            Stop::Failed(Failure::type_error(message, "RedirectURLInvalid"))
        })?;
        if !matches!(next.scheme(), "http" | "https") {
            return Err(Stop::Failed(
                self.failed_to_fetch("UnsupportedRedirectProtocol"),
            ));
        }
        if self.redirects == MOST_REDIRECTS {
            let message = explained("TooManyRedirects: The response redirected too many times");
            return Err(Stop::Failed(Failure::type_error(
                message,
                "TooManyRedirects",
            )));
        }
        if self.is_for_packages() && may_hold_credentials(&next) {
            let message = "Credential-bearing or unsupported package redirect URL";
            return Err(Stop::Failed(Failure::type_error(
                message,
                "ERR_INVALID_URL",
            )));
        }
        if next.fragment().is_none() {
            next.set_fragment(self.url.fragment());
        }
        Ok(next)
    }

    fn follow(&mut self, status: u16, next: Url) {
        if self.url.origin() != next.origin() {
            drop_headers(&mut self.headers, &CREDENTIALS);
        }
        let becomes_get = match status {
            303 => self.method != "HEAD",
            301 | 302 => self.method == "POST",
            _ => false,
        };
        if becomes_get {
            self.method = get();
            self.content = Content::None;
            drop_headers(&mut self.headers, &ABOUT_A_BODY);
        }
        self.redirects += 1;
        self.url = next;
        self.prepare();
    }

    fn respond(&mut self, mut head: Head) -> Result<(), Stop> {
        let has_no_body = self.method == "HEAD" || matches!(head.status, 204 | 205 | 304);
        let body = if has_no_body {
            Body::EMPTY
        } else {
            head.body().map_err(|why| self.malformed(why))?
        };
        let from = head.header(service::URL).filter(|_| self.is_relayed);
        let url = from.map_or_else(|| self.url.to_string(), str::to_owned);
        let was_redirected = self.is_relayed && head.header(service::REDIRECTED).is_some();
        if self.is_relayed {
            head.headers.retain(|(name, _)| !service::is_own(name));
        }
        // The service has unpacked the body already.
        let packed = head.header("content-encoding").filter(|_| !self.is_relayed);
        let packed = packed.map(|coding| coding.trim().to_ascii_lowercase());
        let answer = Answer {
            status: head.status,
            status_text: &head.reason,
            url: &url,
            redirected: self.redirects > 0 || was_redirected,
            body_encoding: packed.as_deref().filter(|coding| can_unpack(coding)),
            headers: &head.headers,
        };
        self.response = Some(Response {
            head: serde_json::to_vec(&answer).expect("strings and numbers"),
            body,
        });
        if body.is_over() {
            self.stop();
        }
        Ok(())
    }

    /// The answer's head as JSON.
    pub fn answer(&mut self) -> Result<Vec<u8>, i32> {
        let not_yet = self.advance();
        match (&self.response, &self.failure) {
            (Some(response), _) => Ok(response.head.clone()),
            (None, Some(_)) => Err(ERROR),
            (None, None) => Err(not_yet),
        }
    }

    /// Whether it needs a place to go on.
    pub fn is_waiting(&self) -> bool {
        self.place.is_none() && self.response.is_none() && self.failure.is_none()
    }

    /// Whether a part of the answer's body is missing that nobody waits for.
    fn is_left_alone(&self) -> bool {
        let is_open = |response: &Response| !response.body.is_over();
        !self.is_awaited && self.place.is_some() && self.response.as_ref().is_some_and(is_open)
    }

    /// Takes in what has come of a body that nobody waits for. At its end the place is free. Answers whether
    /// there may be more at once.
    pub fn take_in(&mut self) -> bool {
        if !self.is_left_alone() {
            return false;
        }
        let mut piece = vec![0; PIECE_BYTES];
        for _ in 0..PIECES {
            match self.read_on(&mut piece) {
                Ok(count) => self.kept.add(&piece[..count]),
                Err(Dry::Again) => return false,
                // The next call of `read` says it, behind what came before.
                Err(Dry::Broken) => self.stop(),
            }
            if self.place.is_none() {
                return false;
            }
        }
        true
    }

    /// What brings more for [`Request::take_in`].
    pub fn left_alone(&self) -> Option<Watch> {
        let stream = self.is_left_alone().then_some(&self.stream);
        stream.and_then(|stream| stream.wait_for(false))
    }

    /// The next bytes of the body from the connection.
    fn read_on(&mut self, into: &mut [u8]) -> Result<usize, Dry> {
        let response = self.response.as_mut().ok_or(Dry::Again)?;
        let read = response.body.read(&mut self.input, &mut self.stream, into);
        if response.body.is_over() {
            self.stop();
        }
        read
    }

    /// Bytes of the answer's body, and none at its end.
    pub fn read(&mut self, into: &mut [u8]) -> Result<usize, i32> {
        let read = self.read_now(into);
        self.is_awaited = read == Err(AGAIN);
        read
    }

    fn read_now(&mut self, into: &mut [u8]) -> Result<usize, i32> {
        self.advance();
        if self.failure.is_some() {
            return Err(ERROR);
        }
        let kept = self.kept.take(into);
        if kept > 0 {
            return Ok(kept);
        }
        let read = self.read_on(into);
        if read == Err(Dry::Broken)
            && let Stop::Failed(failure) = closed()
        {
            self.fail(failure);
        }
        Ok(read?)
    }

    /// Adds to the body of a request that was started with [`Upload::Written`].
    pub fn write(&mut self, bytes: &[u8]) -> i32 {
        self.advance();
        let Content::Written(body) = &mut self.content else {
            // Without one from the start, or a redirect has dropped it.
            return if self.redirects > 0 { ERROR } else { BADF };
        };
        if body.ended {
            return ERROR;
        }
        if bytes.is_empty() {
            return 0;
        }
        if self.unsent.len() - self.sent >= MOST_UNSENT {
            return AGAIN;
        }
        body.bytes += bytes.len() as u64;
        match body.declared {
            Some(declared) if body.bytes > declared => {
                let failure = body.mismatch(declared);
                self.fail(failure);
            }
            Some(_) => self.unsent.extend_from_slice(bytes),
            None => {
                let size = format!("{:x}\r\n", bytes.len());
                self.unsent.extend_from_slice(size.as_bytes());
                self.unsent.extend_from_slice(bytes);
                self.unsent.extend_from_slice(b"\r\n");
            }
        }
        if self.failure.is_none() {
            self.send();
        }
        bytes.len() as i32
    }

    /// The body is complete.
    pub fn end(&mut self) -> i32 {
        let Content::Written(body) = &mut self.content else {
            return if self.redirects > 0 { 0 } else { BADF };
        };
        if std::mem::replace(&mut body.ended, true) {
            return 0;
        }
        match body.declared {
            Some(declared) if body.bytes < declared => {
                let failure = body.mismatch(declared);
                self.fail(failure);
            }
            Some(_) => {}
            None => self.unsent.extend_from_slice(b"0\r\n\r\n"),
        }
        self.advance();
        0
    }

    pub fn failure(&self) -> Option<&Failure> {
        self.failure.as_ref()
    }

    /// What brings the answer, or with `writes` room for more of the body.
    pub fn wait_for(&self, writes: bool) -> Vec<Watch> {
        let sending = writes || self.sent < self.unsent.len();
        let sending = self.stream.wait_for(true).filter(|_| sending);
        let reading = self.stream.wait_for(false).filter(|_| !writes);
        reading.into_iter().chain(sending).collect()
    }
}

const CREDENTIALS: [&str; 5] = [
    "authorization",
    "cookie",
    "cookie2",
    "proxy-authorization",
    "www-authenticate",
];
const ABOUT_A_BODY: [&str; 5] = [
    "content-encoding",
    "content-language",
    "content-length",
    "content-location",
    "content-type",
];

fn is_same(name: &str, other: &str) -> bool {
    name.eq_ignore_ascii_case(other)
}

fn drop_headers(headers: &mut Vec<(String, String)>, names: &[&str]) {
    headers.retain(|(name, _)| !names.iter().any(|other| is_same(name, other)));
}

fn declared(headers: &[(String, String)]) -> Option<u64> {
    let mut found = headers
        .iter()
        .filter(|(name, _)| is_same(name, "content-length"));
    found.next()?.1.trim().parse().ok()
}

fn is_token(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || b"!#$%&'*+-.^_`|~".contains(&byte)
}

/// Names of tokens, and values of one byte for each character.
fn check_header((name, value): &(String, String)) -> Result<(), Failure> {
    if name.is_empty() || !name.bytes().all(is_token) {
        let message = format!("Invalid header name: '{name}'");
        return Err(Failure::type_error(message, "ERR_INVALID_HTTP_TOKEN"));
    }
    let is_allowed = |char: char| match u8::try_from(u32::from(char)) {
        Ok(byte) => byte == b'\t' || byte >= b' ' && byte != 0x7f,
        Err(_) => false,
    };
    if !value.chars().all(is_allowed) {
        let message = format!("Invalid header value for '{name}'");
        return Err(Failure::type_error(message, "ERR_INVALID_CHAR"));
    }
    Ok(())
}

/// What `DecompressionStream` of the runtime has.
fn can_unpack(coding: &str) -> bool {
    matches!(coding, "gzip" | "x-gzip" | "deflate" | "br" | "zstd")
}

/// A user, a query, or an option of a registry that stands in the path, as in `//host/:_authToken=secret`.
fn may_hold_credentials(url: &Url) -> bool {
    const OPTIONS: [&str; 5] = [
        ":_authtoken=",
        ":_auth=",
        ":username=",
        ":_username=",
        ":_password=",
    ];
    if url.query().is_some() || url.password().is_some() || !url.username().is_empty() {
        return true;
    }
    let text = url.as_str().to_ascii_lowercase();
    OPTIONS.iter().any(|option| text.contains(option))
}

fn host_and_port(url: &Url) -> String {
    let host = url.host_str().unwrap_or_default();
    match url.port() {
        Some(port) => format!("{host}:{port}"),
        None => host.to_owned(),
    }
}

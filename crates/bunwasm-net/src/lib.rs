//! The network calls of the runtime's JavaScript and of the package manager (docs/network.md),
//! made of the C library's sockets. The guest is an ordinary POSIX program here, so this code
//! also runs natively in its unit tests.
//!
//! No call waits, except [`Net::poll`] and whatever needs the address of a name. Each works on a
//! handle, a number above 0, and answers a number that is not negative or one of the codes below.
use std::cell::RefCell;
use std::collections::HashMap;

use bunwasm_process::Watch;

mod address;
mod body;
mod failure;
mod request;
mod socket;
#[cfg(test)]
mod tests;

pub use address::Address;
pub use failure::Failure;
pub use request::{SERVICE, Upload};

use address::{Wanted, found_json, lookup};
use request::Request;
use socket::{Listener, Stream};

/// [`Net::error`] says why.
pub const ERROR: i32 = -1;
/// There is nothing yet. [`Net::wait_for`] says what to wait for.
pub const AGAIN: i32 = -2;
/// No such handle, or not one for this call.
pub const BADF: i32 = -3;

enum Handle {
    Listener(Listener),
    Stream(Stream),
    Request(Box<Request>),
}

pub struct Net {
    handles: HashMap<i32, Handle>,
    last: i32,
    /// Why the last call failed that belongs to no handle.
    failure: Option<Failure>,
    /// The path of [`SERVICE`].
    service: String,
}

impl Default for Net {
    fn default() -> Net {
        Net::with_service(SERVICE)
    }
}

thread_local! {
    static NET: RefCell<Net> = RefCell::default();
}

/// The handles of this process.
pub fn with<T>(call: impl FnOnce(&mut Net) -> T) -> T {
    NET.with_borrow_mut(call)
}

fn count(result: Result<usize, i32>) -> i32 {
    result.map_or_else(|code| code, |count| count as i32)
}

impl Net {
    /// Sends requests for other computers to the socket at `service`.
    pub fn with_service(service: &str) -> Net {
        Net {
            handles: HashMap::new(),
            last: 0,
            failure: None,
            service: service.to_owned(),
        }
    }

    fn keep(&mut self, handle: Handle) -> i32 {
        self.last += 1;
        self.handles.insert(self.last, handle);
        self.last
    }

    fn keep_or_fail(&mut self, handle: Result<Handle, Failure>) -> i32 {
        match handle {
            Ok(handle) => self.keep(handle),
            Err(failure) => {
                self.failure = Some(failure);
                ERROR
            }
        }
    }

    // ── servers and connections ───────────────────────────────────────────

    /// A server for `host`, which is a name or an address. Port 0 takes any that is free.
    pub fn listen(&mut self, host: &str, port: i32) -> i32 {
        self.keep_or_fail(Listener::listen(host, port).map(Handle::Listener))
    }

    /// A server at a path, or with a leading NUL at a name that no file has. With `owns_file`
    /// the file goes when the server closes.
    pub fn listen_path(&mut self, path: &str, owns_file: bool) -> i32 {
        self.keep_or_fail(Listener::listen_path(path, owns_file).map(Handle::Listener))
    }

    pub fn accept(&mut self, listener: i32) -> i32 {
        let accepted = match self.handles.get(&listener) {
            Some(Handle::Listener(listener)) => listener.accept(),
            _ => return BADF,
        };
        match accepted {
            Ok(stream) => self.keep(Handle::Stream(stream)),
            Err(code) => code,
        }
    }

    /// Whether anybody answers shows with the first [`Net::write`].
    pub fn connect(&mut self, host: &str, port: i32) -> i32 {
        let stream = u16::try_from(port)
            .map(|port| Handle::Stream(Stream::connect(host, port)))
            .map_err(|_| Failure::bad_port(port));
        self.keep_or_fail(stream)
    }

    pub fn connect_path(&mut self, path: &str) -> i32 {
        self.keep(Handle::Stream(Stream::connect_path(path)))
    }

    /// 0 at the end of the stream or the body.
    pub fn read(&mut self, handle: i32, into: &mut [u8]) -> i32 {
        match self.handles.get_mut(&handle) {
            Some(Handle::Stream(stream)) => count(stream.read(into)),
            Some(Handle::Request(request)) => count(request.read(into)),
            _ => BADF,
        }
    }

    /// How many bytes were taken. Without any, whether the connection is there.
    pub fn write(&mut self, handle: i32, bytes: &[u8]) -> i32 {
        match self.handles.get_mut(&handle) {
            Some(Handle::Stream(stream)) => count(stream.write(bytes)),
            Some(Handle::Request(request)) => request.write(bytes),
            _ => BADF,
        }
    }

    /// Nothing more will be written.
    pub fn shutdown(&mut self, handle: i32) -> i32 {
        match self.handles.get_mut(&handle) {
            Some(Handle::Stream(stream)) => count(stream.end().map(|()| 0)),
            Some(Handle::Request(request)) => request.end(),
            _ => BADF,
        }
    }

    /// What was written still arrives. A request is given up.
    pub fn close(&mut self, handle: i32) -> i32 {
        self.handles.remove(&handle).map_or(BADF, |_| 0)
    }

    /// The address of this end as JSON.
    pub fn local_addr(&mut self, handle: i32) -> Result<Vec<u8>, i32> {
        Ok(self.local(handle)?.to_json())
    }

    pub fn local_port(&mut self, handle: i32) -> i32 {
        self.local(handle)
            .map_or_else(|code| code, |address| i32::from(address.port()))
    }

    fn local(&mut self, handle: i32) -> Result<Address, i32> {
        let address = match self.handles.get_mut(&handle) {
            Some(Handle::Listener(listener)) => listener.socket().local(),
            Some(Handle::Stream(stream)) => stream.open()?.local(),
            _ => return Err(BADF),
        };
        address.map_err(|_| ERROR)
    }

    /// The address of the other end as JSON.
    pub fn peer_addr(&mut self, handle: i32) -> Result<Vec<u8>, i32> {
        let address = match self.handles.get_mut(&handle) {
            Some(Handle::Stream(stream)) => stream.open()?.peer(),
            _ => return Err(BADF),
        };
        Ok(address.map_err(|_| ERROR)?.to_json())
    }

    // ── requests ──────────────────────────────────────────────────────────

    /// Starts an HTTP request. `meta` is JSON with `method`, `url`, `headers`, `redirect` and
    /// `credentialPolicy`.
    pub fn fetch(&mut self, meta: &[u8], body: Upload) -> i32 {
        let request = Request::start(meta, body, &self.service);
        self.keep_or_fail(request.map(|request| Handle::Request(Box::new(request))))
    }

    /// The head of the answer as JSON, as often as somebody asks.
    pub fn fetch_head(&mut self, handle: i32) -> Result<Vec<u8>, i32> {
        match self.handles.get_mut(&handle) {
            Some(Handle::Request(request)) => request.answer(),
            _ => Err(BADF),
        }
    }

    // ── names ─────────────────────────────────────────────────────────────

    /// The addresses of `host` in the resolver's order, as a JSON list of `{ address, family }`:
    /// those of `family` 4 or 6, or of both with 0. `hints` are Node's.
    pub fn lookup(&mut self, host: &str, family: i32, hints: i32) -> Result<Vec<u8>, i32> {
        let wanted = Wanted {
            family,
            hints,
            port: 0,
        };
        let found = lookup(host, wanted).map(|addresses| found_json(&addresses));
        found.map_err(|failure| {
            self.failure = Some(failure);
            ERROR
        })
    }

    // ── what all of them have ─────────────────────────────────────────────

    /// Why `handle` failed, or for 0 the last call that belongs to none, as JSON.
    pub fn error(&self, handle: i32) -> Result<Vec<u8>, i32> {
        let failure = match self.handles.get(&handle) {
            _ if handle == 0 => self.failure.as_ref(),
            Some(Handle::Stream(stream)) => stream.failure(),
            Some(Handle::Request(request)) => request.failure(),
            Some(Handle::Listener(_)) => None,
            None => return Err(BADF),
        };
        failure.map(Failure::to_json).ok_or(ERROR)
    }

    /// What to wait for before a call that answered [`AGAIN`] is made once more. `writes` for
    /// [`Net::write`].
    pub fn wait_for(&self, handle: i32, writes: bool) -> Vec<Watch> {
        match self.handles.get(&handle) {
            Some(Handle::Listener(listener)) => vec![Watch::Read(listener.socket().descriptor())],
            Some(Handle::Stream(stream)) => stream.wait_for(writes).into_iter().collect(),
            Some(Handle::Request(request)) => request.wait_for(writes),
            None => Vec::new(),
        }
    }

    /// Waits until some handle has something to read, for `timeout_ms` at the most and for ever
    /// when that is negative.
    pub fn poll(&self, timeout_ms: i32) {
        let handles = self.handles.keys();
        let watched: Vec<_> = handles
            .flat_map(|&each| self.wait_for(each, false))
            .collect();
        // A failure ends the wait early, and the caller looks again.
        bunwasm_process::poll(&watched, timeout_ms).ok();
    }
}

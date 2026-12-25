//! The network calls of the runtime's JavaScript and of the package manager (docs/network.md),
//! made of the C library's sockets. The guest is an ordinary POSIX program here, so this code
//! also runs natively in its unit tests.
//!
//! No call waits, except [`Net::poll`] and whatever needs the address of a name. Each works on a
//! handle, a number above 0, and answers a number that is not negative or one of the codes below.
use std::cell::RefCell;
use std::collections::{HashMap, VecDeque};

use bunwasm_process::Watch;

mod address;
mod body;
mod failure;
#[cfg(test)]
mod limit_tests;
mod place;
mod request;
mod socket;
#[cfg(test)]
mod tests;

pub use address::Address;
pub use failure::Failure;
pub use request::{SERVICE, Upload};

use address::{Wanted, found_json, lookup};
use place::Places;
use request::Request;
use socket::{Listener, Stream};

/// [`Net::error`] says why.
pub const ERROR: i32 = -1;
/// There is nothing yet. [`Net::wait_for`] says what to wait for.
pub const AGAIN: i32 = -2;
/// No such handle, or not one for this call.
pub const BADF: i32 = -3;
/// There is nothing yet, and nothing to wait for either. Ask again a little later.
pub const LATER: i32 = -4;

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
    places: Places,
    /// Requests that had no place yet when somebody last looked, in the order in which they came.
    waiting: VecDeque<i32>,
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
        Net::with_places(service, Places::wanted())
    }

    fn with_places(service: &str, places: Places) -> Net {
        Net {
            handles: HashMap::new(),
            last: 0,
            failure: None,
            service: service.to_owned(),
            places,
            waiting: VecDeque::new(),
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

    /// An HTTP request. It begins when somebody asks for its answer. `meta` is JSON with `method`,
    /// `url`, `headers`, `redirect` and `credentialPolicy`.
    pub fn fetch(&mut self, meta: &[u8], body: Upload) -> i32 {
        let request = Request::new(meta, body, &self.service, &self.places);
        let handle = self.keep_or_fail(request.map(|request| Handle::Request(Box::new(request))));
        if handle > 0 {
            self.waiting.push_back(handle);
        }
        handle
    }

    /// The head of the answer as JSON, as often as somebody asks.
    pub fn fetch_head(&mut self, handle: i32) -> Result<Vec<u8>, i32> {
        while self
            .waiting
            .front()
            .is_some_and(|&first| !self.is_waiting(first))
        {
            self.waiting.pop_front();
        }
        let has_more = self.needs_a_place(handle) && self.make_room();
        let Some(Handle::Request(request)) = self.handles.get_mut(&handle) else {
            return Err(BADF);
        };
        request.answer().map_err(|code| match code {
            AGAIN if has_more => LATER,
            code => code,
        })
    }

    fn is_waiting(&self, handle: i32) -> bool {
        matches!(self.handles.get(&handle), Some(Handle::Request(request)) if request.is_waiting())
    }

    /// Whether `handle` gets the next place that becomes free.
    fn needs_a_place(&self, handle: i32) -> bool {
        if !self.places.are_taken() || !self.is_waiting(handle) {
            return false;
        }
        let first = self.waiting.iter().find(|&&each| self.is_waiting(each));
        first == Some(&handle)
    }

    /// An answer keeps its place until all of it has come, and nobody has to read it. So the bodies that
    /// nobody waits for are taken in, as Bun takes in every body. Answers whether there may be more at once.
    fn make_room(&mut self) -> bool {
        let requests = self.handles.values_mut().filter_map(|handle| match handle {
            Handle::Request(request) => Some(request),
            _ => None,
        });
        let mut has_more = false;
        for request in requests {
            has_more |= request.take_in();
        }
        has_more
    }

    /// What brings the end of an answer that somebody else holds up.
    fn left_alone(&self) -> Vec<Watch> {
        let requests = self.handles.values().filter_map(|handle| match handle {
            Handle::Request(request) => request.left_alone(),
            _ => None,
        });
        requests.collect()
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
            Some(Handle::Request(_)) if self.needs_a_place(handle) => self.left_alone(),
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

//! Sockets that never wait, and connections that find out by themselves which address answers.
use std::collections::VecDeque;
use std::net::SocketAddr;

use bunwasm_process::{Errno, Watch};

use crate::address::{Address, Raw, Wanted, lookup};
use crate::failure::Failure;
use crate::{AGAIN, ERROR};

/// As many clients as Node lets wait.
const BACKLOG: i32 = 511;
#[cfg(not(target_os = "wasi"))]
const NEVER_WAITS: i32 = libc::SOCK_NONBLOCK | libc::SOCK_CLOEXEC;
/// The libc crate doesn't have the second flag for this target.
#[cfg(target_os = "wasi")]
const NEVER_WAITS: i32 = libc::SOCK_NONBLOCK | 0x2000;

/// The descriptor of a socket, closed when nobody has it any more.
pub struct Socket(i32);

impl Drop for Socket {
    fn drop(&mut self) {
        bunwasm_process::close(self.0).ok();
    }
}

fn last_errno() -> Errno {
    std::io::Error::last_os_error()
        .raw_os_error()
        .unwrap_or(libc::EIO)
}

fn checked(result: i32) -> Result<i32, Errno> {
    if result < 0 {
        return Err(last_errno());
    }
    Ok(result)
}

/// How many bytes a call moved.
fn moved(count: isize) -> Result<usize, Errno> {
    usize::try_from(count).map_err(|_| last_errno())
}

impl Socket {
    fn new(family: i32) -> Result<Socket, Errno> {
        // SAFETY: takes numbers.
        checked(unsafe { libc::socket(family, libc::SOCK_STREAM | NEVER_WAITS, 0) }).map(Socket)
    }

    pub fn descriptor(&self) -> i32 {
        self.0
    }

    fn turn_on(&self, level: i32, option: i32) -> Result<(), Errno> {
        let on = 1i32;
        // SAFETY: reads the four bytes of `on`.
        checked(unsafe { libc::setsockopt(self.0, level, option, (&raw const on).cast(), 4) })?;
        Ok(())
    }

    pub fn listen(address: &Address) -> Result<Socket, Errno> {
        let raw = address.raw()?;
        let socket = Socket::new(address.family())?;
        if matches!(address, Address::Inet(_)) {
            socket.turn_on(libc::SOL_SOCKET, libc::SO_REUSEADDR)?;
        }
        // SAFETY: an address that outlives the call.
        checked(unsafe { libc::bind(socket.0, raw.pointer(), raw.length) })?;
        // SAFETY: takes numbers.
        checked(unsafe { libc::listen(socket.0, BACKLOG) })?;
        Ok(socket)
    }

    /// The next client. EAGAIN when none waits.
    pub fn accept(&self) -> Result<Socket, Errno> {
        // SAFETY: nobody asks for the address here.
        let fd = unsafe {
            libc::accept4(
                self.0,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                NEVER_WAITS,
            )
        };
        let socket = checked(fd).map(Socket)?;
        socket.send_at_once();
        Ok(socket)
    }

    /// A socket on its way to `address`. Whether it got there is known when it can be written to.
    fn dial(address: &Address) -> Result<Socket, Errno> {
        let raw = address.raw()?;
        let socket = Socket::new(address.family())?;
        socket.send_at_once();
        // SAFETY: an address that outlives the call.
        match checked(unsafe { libc::connect(socket.0, raw.pointer(), raw.length) }) {
            Ok(_) | Err(libc::EINPROGRESS) => Ok(socket),
            Err(errno) => Err(errno),
        }
    }

    /// Without this, a small answer can wait for the receipt of the one before it.
    fn send_at_once(&self) {
        // One without ports has no such option.
        self.turn_on(libc::IPPROTO_TCP, libc::TCP_NODELAY).ok();
    }

    /// What has become of the connection: nothing yet, or whether it is there.
    fn arrival(&self) -> Option<Result<(), Errno>> {
        match bunwasm_process::is_ready(self.0, libc::POLLOUT) {
            Ok(true) => {}
            Ok(false) => return None,
            Err(errno) => return Some(Err(errno)),
        }
        let mut errno = 0i32;
        let mut size = 4;
        // SAFETY: room for a number, and its size.
        let result = checked(unsafe {
            let to = (&raw mut errno).cast();
            libc::getsockopt(self.0, libc::SOL_SOCKET, libc::SO_ERROR, to, &mut size)
        });
        Some(match (result, errno) {
            (Err(errno), _) => Err(errno),
            (Ok(_), 0) => Ok(()),
            (Ok(_), errno) => Err(errno),
        })
    }

    fn receive(&self, into: &mut [u8]) -> Result<usize, Errno> {
        // SAFETY: `into` is writable for its length.
        moved(unsafe { libc::recv(self.0, into.as_mut_ptr().cast(), into.len(), 0) })
    }

    fn send(&self, bytes: &[u8]) -> Result<usize, Errno> {
        // SAFETY: `bytes` is readable for its length.
        moved(unsafe {
            libc::send(
                self.0,
                bytes.as_ptr().cast(),
                bytes.len(),
                libc::MSG_NOSIGNAL,
            )
        })
    }

    /// Says that nothing more comes from here.
    fn end(&self) -> Result<(), Errno> {
        // SAFETY: takes numbers.
        checked(unsafe { libc::shutdown(self.0, libc::SHUT_WR) })?;
        Ok(())
    }

    pub fn local(&self) -> Result<Address, Errno> {
        self.named(libc::getsockname)
    }

    pub fn peer(&self) -> Result<Address, Errno> {
        self.named(libc::getpeername)
    }

    fn named(
        &self,
        ask: unsafe extern "C" fn(i32, *mut libc::sockaddr, *mut libc::socklen_t) -> i32,
    ) -> Result<Address, Errno> {
        let mut raw = Raw::empty();
        let mut length = raw.length;
        // SAFETY: room for an address, and its size.
        checked(unsafe { ask(self.0, raw.pointer_mut(), &mut length) })?;
        raw.length = length;
        raw.address().ok_or(libc::EAFNOSUPPORT)
    }
}

/// A connection that is not there yet.
struct Attempt {
    socket: Socket,
    address: Address,
    /// The addresses to try after this one.
    others: VecDeque<Address>,
}

enum State {
    Connecting(Attempt),
    Open(Socket),
    Closed,
}

/// One end of a connection. Its calls answer [`AGAIN`] when they would have to wait.
pub struct Stream {
    state: State,
    failure: Option<Failure>,
}

impl Stream {
    pub fn accepted(socket: Socket) -> Stream {
        Stream {
            state: State::Open(socket),
            failure: None,
        }
    }

    /// A name that nobody has, or a port where nobody listens, is a failure of the stream.
    pub fn connect(host: &str, port: u16) -> Stream {
        let wanted = Wanted {
            port,
            ..Wanted::default()
        };
        match lookup(host, wanted) {
            Ok(found) => Stream::to_first(found.into_iter().map(Address::Inet).collect()),
            Err(failure) => Stream {
                state: State::Closed,
                failure: Some(failure),
            },
        }
    }

    pub fn connect_path(path: &str) -> Stream {
        Stream::to_first(VecDeque::from([Address::Unix(path.into())]))
    }

    pub fn closed() -> Stream {
        Stream {
            state: State::Closed,
            failure: None,
        }
    }

    fn to_first(addresses: VecDeque<Address>) -> Stream {
        let mut stream = Stream::closed();
        stream.try_each(addresses);
        stream
    }

    /// The failure that stays is the one of the last address, or of the first that is crowded.
    fn try_each(&mut self, mut others: VecDeque<Address>) {
        while let Some(address) = others.pop_front() {
            match Socket::dial(&address) {
                Ok(socket) => {
                    self.state = State::Connecting(Attempt {
                        socket,
                        address,
                        others,
                    });
                    return;
                }
                Err(errno) => self.refused(errno, &address),
            }
        }
    }

    fn refused(&mut self, errno: Errno, address: &Address) {
        if !self.is_crowded() {
            self.failure = Some(Failure::of_socket("connect", errno, &address.to_string()));
        }
    }

    /// Whether somebody listens, but has as many clients waiting as may wait there. Nothing tells when that changes.
    pub fn is_crowded(&self) -> bool {
        self.has_failed_with("EAGAIN")
    }

    /// Whether the system has as many connections as it can have. One that has ended counts until both sides know it.
    pub fn has_no_room(&self) -> bool {
        self.has_failed_with("ENFILE")
    }

    fn has_failed_with(&self, code: &str) -> bool {
        let failure = self.failure.as_ref();
        failure.is_some_and(|failure| failure.code.as_deref() == Some(code))
    }

    pub fn failure(&self) -> Option<&Failure> {
        self.failure.as_ref()
    }

    /// The socket once the connection is there.
    pub fn open(&mut self) -> Result<&Socket, i32> {
        while let State::Connecting(attempt) = &self.state {
            let arrival = attempt.socket.arrival().ok_or(AGAIN)?;
            if let State::Connecting(attempt) = std::mem::replace(&mut self.state, State::Closed) {
                self.arrived(attempt, arrival);
            }
        }
        match &self.state {
            State::Open(socket) => Ok(socket),
            _ => Err(ERROR),
        }
    }

    fn arrived(&mut self, attempt: Attempt, arrival: Result<(), Errno>) {
        match arrival {
            Ok(()) => {
                self.failure = None;
                self.state = State::Open(attempt.socket);
            }
            Err(errno) => {
                self.refused(errno, &attempt.address);
                self.try_each(attempt.others);
            }
        }
    }

    /// The connection stays: what the peer had sent before one direction broke can still be read.
    fn broke(&mut self, syscall: &str, errno: Errno) -> i32 {
        if matches!(errno, libc::EAGAIN | libc::EINTR) {
            return AGAIN;
        }
        let peer = match &self.state {
            State::Open(socket) => socket.peer().ok(),
            _ => None,
        };
        let peer = peer.map(|peer| peer.to_string()).unwrap_or_default();
        self.failure = Some(Failure::of_socket(syscall, errno, &peer));
        ERROR
    }

    /// 0 at the end.
    pub fn read(&mut self, into: &mut [u8]) -> Result<usize, i32> {
        let received = self.open()?.receive(into);
        received.map_err(|errno| self.broke("read", errno))
    }

    /// Without bytes, whether the connection is there.
    pub fn write(&mut self, bytes: &[u8]) -> Result<usize, i32> {
        let socket = self.open()?;
        if bytes.is_empty() {
            return Ok(0);
        }
        let sent = socket.send(bytes);
        sent.map_err(|errno| self.broke("write", errno))
    }

    pub fn end(&mut self) -> Result<(), i32> {
        let ended = self.open()?.end();
        ended.map_err(|errno| self.broke("shutdown", errno))
    }

    pub fn close(&mut self) {
        self.state = State::Closed;
    }

    /// What to wait for before a call that answered [`AGAIN`] is made once more.
    pub fn wait_for(&self, writes: bool) -> Option<Watch> {
        match &self.state {
            State::Connecting(attempt) => Some(Watch::Write(attempt.socket.descriptor())),
            State::Open(socket) if writes => Some(Watch::Write(socket.descriptor())),
            State::Open(socket) => Some(Watch::Read(socket.descriptor())),
            State::Closed => None,
        }
    }
}

/// A server's socket.
pub struct Listener {
    socket: Socket,
    /// The file that goes with it.
    path: Option<String>,
}

impl Listener {
    pub fn listen(host: &str, port: i32) -> Result<Listener, Failure> {
        let port = u16::try_from(port).map_err(|_| Failure::bad_port(port))?;
        let wanted = Wanted {
            port,
            ..Wanted::default()
        };
        let addresses = lookup(if host.is_empty() { "0.0.0.0" } else { host }, wanted)?;
        Listener::at_first(&addresses).map_err(|errno| match errno {
            libc::EADDRINUSE => {
                let message = format!("Failed to start server. Is port {port} in use?");
                Failure::new("Error", message, Some("EADDRINUSE")).with_syscall("listen")
            }
            _ => Failure::of_socket("listen", errno, &format!("{host}:{port}")),
        })
    }

    fn at_first(addresses: &[SocketAddr]) -> Result<Listener, Errno> {
        let mut last = libc::EADDRNOTAVAIL;
        for &address in addresses {
            match Socket::listen(&Address::Inet(address)) {
                Ok(socket) => return Ok(Listener { socket, path: None }),
                Err(errno) => last = errno,
            }
        }
        Err(last)
    }

    /// With `owns_file`, the file goes when the listener closes.
    pub fn listen_path(path: &str, owns_file: bool) -> Result<Listener, Failure> {
        let socket = Socket::listen(&Address::Unix(path.into()))
            .map_err(|errno| Failure::of_socket("listen", errno, path))?;
        let has_file = owns_file && !path.starts_with('\0');
        Ok(Listener {
            socket,
            path: has_file.then(|| path.to_owned()),
        })
    }

    pub fn accept(&self) -> Result<Stream, i32> {
        match self.socket.accept() {
            Ok(socket) => Ok(Stream::accepted(socket)),
            Err(libc::EAGAIN | libc::EINTR | libc::ECONNABORTED) => Err(AGAIN),
            Err(_) => Err(ERROR),
        }
    }

    pub fn socket(&self) -> &Socket {
        &self.socket
    }
}

impl Drop for Listener {
    fn drop(&mut self) {
        let Some(path) = &self.path else {
            return;
        };
        // Somebody else may have removed it already.
        std::fs::remove_file(path).ok();
    }
}

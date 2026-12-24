//! Child processes, pipes, waiting and signals, made of the C library's calls. The guest is an
//! ordinary POSIX program here, so this code also runs natively in its unit tests.
//!
//! Signals that have a JavaScript handler, and SIGCHLD, are blocked and read from a `signalfd`.
//! A wait can therefore watch them like any descriptor, and one that comes just before the wait
//! still ends it.
use std::cell::RefCell;
use std::collections::VecDeque;
use std::ffi::{CString, NulError};
use std::io;
use std::mem::MaybeUninit;

/// A positive error number of the platform.
pub type Errno = i32;

fn last_errno() -> Errno {
    io::Error::last_os_error()
        .raw_os_error()
        .unwrap_or(libc::EIO)
}

fn checked(result: i32) -> Result<i32, Errno> {
    if result < 0 {
        return Err(last_errno());
    }
    Ok(result)
}

/// For the calls that answer with the error itself.
fn succeeded(errno: Errno) -> Result<(), Errno> {
    if errno != 0 {
        return Err(errno);
    }
    Ok(())
}

pub fn id() -> i32 {
    // SAFETY: takes nothing and cannot fail.
    unsafe { libc::getpid() }
}

pub fn parent_id() -> i32 {
    // SAFETY: takes nothing and cannot fail.
    unsafe { libc::getppid() }
}

/// Whether `path` is a regular file that this process may run.
pub fn can_run(path: &str) -> bool {
    let Ok(name) = CString::new(path) else {
        return false;
    };
    // SAFETY: a NUL-terminated string that outlives the call.
    let allowed = unsafe { libc::access(name.as_ptr(), libc::X_OK) } == 0;
    allowed && std::fs::metadata(path).is_ok_and(|meta| meta.is_file())
}

// ── descriptors ───────────────────────────────────────────────────────────

/// Which end of a new pipe this process keeps.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Keep {
    Read,
    Write,
}

/// A pipe as `(read, write)`. The end this process keeps never waits. No child gets either end
/// unless a [`Binding`] names it.
pub fn pipe(keep: Keep) -> Result<(i32, i32), Errno> {
    let mut ends = [0; 2];
    // SAFETY: room for both descriptors.
    checked(unsafe { libc::pipe2(ends.as_mut_ptr(), libc::O_CLOEXEC) })?;
    let own = match keep {
        Keep::Read => ends[0],
        Keep::Write => ends[1],
    };
    set_nonblocking(own).inspect_err(|_| {
        close(ends[0]).ok();
        close(ends[1]).ok();
    })?;
    Ok((ends[0], ends[1]))
}

/// Takes over a pipe end that the parent process handed down: it never waits, and children of
/// this process don't get it.
pub fn adopt(fd: i32) -> Result<(), Errno> {
    set_nonblocking(fd)?;
    // SAFETY: changes a flag of a descriptor number.
    checked(unsafe { libc::fcntl(fd, libc::F_SETFD, libc::FD_CLOEXEC) })?;
    Ok(())
}

fn set_nonblocking(fd: i32) -> Result<(), Errno> {
    // SAFETY: reads and changes the status flags of a descriptor number.
    unsafe {
        let flags = checked(libc::fcntl(fd, libc::F_GETFL))?;
        checked(libc::fcntl(fd, libc::F_SETFL, flags | libc::O_NONBLOCK))?;
    }
    Ok(())
}

pub fn close(fd: i32) -> Result<(), Errno> {
    // SAFETY: a number; one that is not open is EBADF.
    checked(unsafe { libc::close(fd) })?;
    Ok(())
}

/// At most `room` bytes that are there now, none at the end of the file, and EAGAIN when reading
/// would wait.
pub fn read(fd: i32, room: usize) -> Result<Vec<u8>, Errno> {
    // Other programs share the standard streams, so their flags stay as they are.
    if fd <= libc::STDERR_FILENO && !is_ready(fd, libc::POLLIN)? {
        return Err(libc::EAGAIN);
    }
    let mut bytes = vec![0; room];
    // SAFETY: `bytes` is writable for its length.
    let count = unsafe { libc::read(fd, bytes.as_mut_ptr().cast(), room) };
    if count < 0 {
        return Err(last_errno());
    }
    bytes.truncate(count as usize);
    Ok(bytes)
}

/// Writes what fits into a pipe that never waits. EAGAIN when nothing does.
pub fn write(fd: i32, bytes: &[u8]) -> Result<usize, Errno> {
    // SAFETY: `bytes` is readable for its length.
    let count = unsafe { libc::write(fd, bytes.as_ptr().cast(), bytes.len()) };
    if count < 0 {
        return Err(last_errno());
    }
    Ok(count as usize)
}

fn is_ready(fd: i32, events: i16) -> Result<bool, Errno> {
    let mut asked = [libc::pollfd {
        fd,
        events,
        revents: 0,
    }];
    poll_descriptors(&mut asked, 0).map(|ready| ready > 0)
}

fn poll_descriptors(asked: &mut [libc::pollfd], timeout_ms: i32) -> Result<usize, Errno> {
    // SAFETY: `asked` is valid for its length.
    let ready = unsafe { libc::poll(asked.as_mut_ptr(), asked.len() as _, timeout_ms) };
    match checked(ready) {
        Ok(ready) => Ok(ready as usize),
        Err(libc::EINTR) => Ok(0),
        Err(errno) => Err(errno),
    }
}

// ── children ──────────────────────────────────────────────────────────────

/// Where a descriptor of a child leads.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Source {
    /// To what this descriptor of the calling process leads to.
    Descriptor(i32),
    /// To `/dev/null`.
    Nothing,
}

/// Makes `source` descriptor `child` of a child.
#[derive(Clone, Copy, Debug)]
pub struct Binding {
    pub child: i32,
    pub source: Source,
}

/// A program to start. It gets the descriptors in `bindings` and no others.
pub struct Program<'a> {
    /// A path, or a bare name to look for in the directories of `search`.
    pub file: &'a str,
    pub search: Option<&'a str>,
    pub argv: &'a [String],
    /// Each as `NAME=value`.
    pub env: &'a [String],
    pub cwd: &'a str,
    pub bindings: &'a [Binding],
    /// Begins a session of its own, so signals for this process's group don't reach it.
    pub detached: bool,
}

struct Actions(Box<libc::posix_spawn_file_actions_t>);

impl Actions {
    fn new() -> Result<Actions, Errno> {
        let mut actions = Box::new(MaybeUninit::uninit());
        // SAFETY: initializes the record it gets.
        unsafe {
            succeeded(libc::posix_spawn_file_actions_init(actions.as_mut_ptr()))?;
            Ok(Actions(actions.assume_init()))
        }
    }

    fn change_directory(&mut self, path: &CString) -> Result<(), Errno> {
        // SAFETY: an initialized record, and a string that the call copies.
        succeeded(unsafe {
            libc::posix_spawn_file_actions_addchdir_np(&mut *self.0, path.as_ptr())
        })
    }

    fn duplicate(&mut self, from: i32, to: i32) -> Result<(), Errno> {
        // SAFETY: an initialized record.
        succeeded(unsafe { libc::posix_spawn_file_actions_adddup2(&mut *self.0, from, to) })
    }

    fn open_nothing(&mut self, to: i32) -> Result<(), Errno> {
        let (path, flags) = (c"/dev/null".as_ptr(), libc::O_RDWR);
        // SAFETY: an initialized record, and a string that the call copies.
        succeeded(unsafe {
            libc::posix_spawn_file_actions_addopen(&mut *self.0, to, path, flags, 0)
        })
    }

    fn supply(&mut self, source: Source, child: i32) -> Result<(), Errno> {
        match source {
            Source::Descriptor(fd) => self.duplicate(fd, child),
            Source::Nothing => self.open_nothing(child),
        }
    }

    fn close_from(&mut self, lowest: i32) -> Result<(), Errno> {
        unsafe extern "C" {
            fn posix_spawn_file_actions_addclosefrom_np(
                actions: *mut libc::posix_spawn_file_actions_t,
                lowest: i32,
            ) -> i32;
        }
        // SAFETY: an initialized record.
        succeeded(unsafe { posix_spawn_file_actions_addclosefrom_np(&mut *self.0, lowest) })
    }

    /// The children's numbers begin at 0 without gaps, so closing all above them leaves the
    /// child with nothing but `bindings`.
    fn bind(&mut self, bindings: &[Binding]) -> Result<(), Errno> {
        let children = bindings
            .iter()
            .map(|each| each.child + 1)
            .max()
            .unwrap_or(0);
        let own = bindings.iter().filter_map(Binding::descriptor);
        let mut spare = own.map(|fd| fd + 1).fold(children, i32::max);
        let mut moved = Vec::with_capacity(bindings.len());
        for binding in bindings {
            let Some(parent) = binding.overwritten(children) else {
                moved.push(*binding);
                continue;
            };
            self.duplicate(parent, spare)?;
            let source = Source::Descriptor(spare);
            moved.push(Binding { source, ..*binding });
            spare += 1;
        }
        for Binding { child, source } in moved {
            self.supply(source, child)?;
        }
        self.close_from(children)
    }
}

impl Binding {
    fn descriptor(&self) -> Option<i32> {
        match self.source {
            Source::Descriptor(fd) => Some(fd),
            Source::Nothing => None,
        }
    }

    /// The descriptor behind this binding, if another one may put its own at that number first.
    fn overwritten(&self, children: i32) -> Option<i32> {
        self.descriptor()
            .filter(|&fd| fd != self.child && fd < children)
    }
}

impl Drop for Actions {
    fn drop(&mut self) {
        // SAFETY: initialized in `new`.
        unsafe { libc::posix_spawn_file_actions_destroy(&mut *self.0) };
    }
}

struct Attributes(Box<libc::posix_spawnattr_t>);

impl Attributes {
    /// The child starts with every signal unblocked and at its default action.
    fn new(detached: bool) -> Result<Attributes, Errno> {
        let mut attributes = Box::new(MaybeUninit::uninit());
        let session = if detached { SETSID } else { 0 };
        let flags = libc::POSIX_SPAWN_SETSIGMASK as i32 | libc::POSIX_SPAWN_SETSIGDEF as i32;
        // SAFETY: the first call initializes the record that the others change.
        unsafe {
            succeeded(libc::posix_spawnattr_init(attributes.as_mut_ptr()))?;
            let mut made = Attributes(attributes.assume_init());
            let to = &raw mut *made.0;
            succeeded(libc::posix_spawnattr_setflags(to, (flags | session) as _))?;
            succeeded(libc::posix_spawnattr_setsigmask(to, &Signals::none().0))?;
            succeeded(libc::posix_spawnattr_setsigdefault(to, &Signals::all().0))?;
            Ok(made)
        }
    }
}

/// `POSIX_SPAWN_SETSID`, which the libc crate has for only some platforms.
const SETSID: i32 = 0x80;

impl Drop for Attributes {
    fn drop(&mut self) {
        // SAFETY: initialized in `new`.
        unsafe { libc::posix_spawnattr_destroy(&mut *self.0) };
    }
}

fn strings(list: &[String]) -> Result<Vec<CString>, Errno> {
    list.iter()
        .map(|text| CString::new(text.as_str()).map_err(holds_nul))
        .collect()
}

fn holds_nul(_: NulError) -> Errno {
    libc::EINVAL
}

fn pointers(list: &[CString]) -> Vec<*mut libc::c_char> {
    list.iter()
        .map(|text| text.as_ptr().cast_mut())
        .chain([std::ptr::null_mut()])
        .collect()
}

/// Starts `program` and answers its process ID. A program that is missing or cannot run, or a
/// `cwd` that is no directory, is an error here and leaves no child behind.
pub fn spawn(program: &Program<'_>) -> Result<i32, Errno> {
    hear_children()?;
    let file = CString::new(program.file).map_err(holds_nul)?;
    let search = program.search.map(CString::new).transpose();
    let search = search.map_err(holds_nul)?;
    let cwd = CString::new(program.cwd).map_err(holds_nul)?;
    let (argv, env) = (strings(program.argv)?, strings(program.env)?);
    let mut actions = Actions::new()?;
    actions.change_directory(&cwd)?;
    actions.bind(program.bindings)?;
    let attributes = Attributes::new(program.detached)?;
    let mut pid = 0;
    // SAFETY: strings, lists and records that all outlive the call.
    succeeded(unsafe {
        spawn_file(
            &mut pid,
            file.as_ptr(),
            &*actions.0,
            &*attributes.0,
            pointers(&argv).as_ptr(),
            pointers(&env).as_ptr(),
            search
                .as_ref()
                .map_or(std::ptr::null(), |path| path.as_ptr()),
        )
    })?;
    Ok(pid)
}

/// `posix_spawnp` with a search path of its own.
#[cfg(target_os = "wasi")]
unsafe extern "C" {
    #[link_name = "__waffle_spawnp_with_path"]
    fn spawn_file(
        pid: *mut i32,
        file: *const libc::c_char,
        actions: *const libc::posix_spawn_file_actions_t,
        attributes: *const libc::posix_spawnattr_t,
        argv: *const *mut libc::c_char,
        env: *const *mut libc::c_char,
        search: *const libc::c_char,
    ) -> i32;
}

/// Unit tests look in this process's own PATH.
#[cfg(not(target_os = "wasi"))]
unsafe fn spawn_file(
    pid: *mut i32,
    file: *const libc::c_char,
    actions: *const libc::posix_spawn_file_actions_t,
    attributes: *const libc::posix_spawnattr_t,
    argv: *const *mut libc::c_char,
    env: *const *mut libc::c_char,
    _search: *const libc::c_char,
) -> i32 {
    // SAFETY: the caller's, with the same contract.
    unsafe { libc::posix_spawnp(pid, file, actions, attributes, argv, env) }
}

/// How a child ended.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Exit {
    Code(i32),
    Signal(i32),
}

/// Collects child `pid` if it has ended. A second time is ECHILD.
pub fn collect(pid: i32) -> Result<Option<Exit>, Errno> {
    let mut status = 0;
    // SAFETY: room for the status.
    if checked(unsafe { libc::waitpid(pid, &mut status, libc::WNOHANG) })? == 0 {
        return Ok(None);
    }
    if libc::WIFSIGNALED(status) {
        return Ok(Some(Exit::Signal(libc::WTERMSIG(status))));
    }
    Ok(Some(Exit::Code(libc::WEXITSTATUS(status))))
}

/// Whether [`collect`] has an answer for `pid`, also when that is an error.
fn has_ended(pid: i32) -> bool {
    let mut found = MaybeUninit::<libc::siginfo_t>::zeroed();
    let options = libc::WEXITED | libc::WNOHANG | libc::WNOWAIT;
    // SAFETY: room for the record, which is all zeros when nothing was found.
    unsafe {
        let result = libc::waitid(libc::P_PID, pid as _, found.as_mut_ptr(), options);
        result < 0 || found.assume_init().si_pid() != 0
    }
}

/// Signal 0 only asks whether the process is there. A negative `pid` means a process group.
pub fn kill(pid: i32, signal: i32) -> Result<(), Errno> {
    // SAFETY: takes numbers.
    checked(unsafe { libc::kill(pid, signal) })?;
    Ok(())
}

// ── signals ───────────────────────────────────────────────────────────────

#[derive(Clone, Copy)]
struct Signals(libc::sigset_t);

impl Signals {
    fn none() -> Signals {
        let mut set = MaybeUninit::uninit();
        // SAFETY: initializes the set.
        unsafe {
            libc::sigemptyset(set.as_mut_ptr());
            Signals(set.assume_init())
        }
    }

    fn all() -> Signals {
        let mut set = MaybeUninit::uninit();
        // SAFETY: initializes the set.
        unsafe {
            libc::sigfillset(set.as_mut_ptr());
            Signals(set.assume_init())
        }
    }

    fn only(signal: i32) -> Result<Signals, Errno> {
        let mut set = Signals::none();
        set.add(signal)?;
        Ok(set)
    }

    fn add(&mut self, signal: i32) -> Result<(), Errno> {
        // SAFETY: an initialized set.
        checked(unsafe { libc::sigaddset(&mut self.0, signal) })?;
        Ok(())
    }

    fn remove(&mut self, signal: i32) -> Result<(), Errno> {
        // SAFETY: an initialized set.
        checked(unsafe { libc::sigdelset(&mut self.0, signal) })?;
        Ok(())
    }

    fn change_mask(&self, how: i32) -> Result<(), Errno> {
        // SAFETY: an initialized set, and no wish for the old one.
        checked(unsafe { libc::sigprocmask(how, &self.0, std::ptr::null_mut()) })?;
        Ok(())
    }
}

/// What a process does with a signal.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Disposition {
    Default,
    Ignore,
    /// Keeps it for [`next_signal`].
    Handle,
}

/// The `signalfd` and what has been read from it.
struct Inbox {
    fd: i32,
    watched: Signals,
    handled: Vec<i32>,
    arrived: VecDeque<i32>,
}

thread_local! {
    static INBOX: RefCell<Option<Inbox>> = const { RefCell::new(None) };
}

const RECORD_BYTES: usize = size_of::<libc::signalfd_siginfo>();
/// Standard signals coalesce, so there is at most one record for each of them.
const RECORDS: usize = 8;

impl Inbox {
    fn new() -> Result<Inbox, Errno> {
        let watched = Signals::only(libc::SIGCHLD)?;
        watched.change_mask(libc::SIG_BLOCK)?;
        let flags = libc::SFD_CLOEXEC | libc::SFD_NONBLOCK;
        // SAFETY: an initialized set.
        let fd = checked(unsafe { libc::signalfd(-1, &watched.0, flags) })?;
        Ok(Inbox {
            fd,
            watched,
            handled: Vec::new(),
            arrived: VecDeque::new(),
        })
    }

    fn update(&self) -> Result<(), Errno> {
        // SAFETY: the descriptor of this inbox and an initialized set.
        checked(unsafe { libc::signalfd(self.fd, &self.watched.0, 0) })?;
        Ok(())
    }

    fn handle(&mut self, signal: i32) -> Result<(), Errno> {
        if self.handled.contains(&signal) {
            return Ok(());
        }
        self.watched.add(signal)?;
        Signals::only(signal)?.change_mask(libc::SIG_BLOCK)?;
        set_action(signal, libc::SIG_DFL)?;
        self.update()?;
        self.handled.push(signal);
        Ok(())
    }

    /// Whether one that nobody has taken yet was here.
    fn forget(&mut self, signal: i32) -> Result<bool, Errno> {
        self.handled.retain(|&each| each != signal);
        let count = self.arrived.len();
        self.arrived.retain(|&each| each != signal);
        if signal != libc::SIGCHLD {
            self.watched.remove(signal)?;
            self.update()?;
        }
        Ok(self.arrived.len() < count)
    }

    /// Reads all records. Those of children only end a wait, unless somebody handles SIGCHLD too.
    fn receive(&mut self) {
        let mut records = [0u8; RECORD_BYTES * RECORDS];
        loop {
            // SAFETY: `records` is writable for its length.
            let count = unsafe { libc::read(self.fd, records.as_mut_ptr().cast(), records.len()) };
            if count <= 0 {
                return;
            }
            for record in records[..count as usize].chunks_exact(RECORD_BYTES) {
                self.keep(u32::from_ne_bytes([record[0], record[1], record[2], record[3]]) as i32);
            }
        }
    }

    fn keep(&mut self, signal: i32) {
        if self.handled.contains(&signal) && !self.arrived.contains(&signal) {
            self.arrived.push_back(signal);
        }
    }
}

fn with_inbox<R>(act: impl FnOnce(&mut Inbox) -> Result<R, Errno>) -> Result<R, Errno> {
    INBOX.with_borrow_mut(|slot| {
        if slot.is_none() {
            *slot = Some(Inbox::new()?);
        }
        act(slot.as_mut().expect("made above"))
    })
}

fn hear_children() -> Result<(), Errno> {
    with_inbox(|_| Ok(()))
}

fn set_action(signal: i32, action: libc::sighandler_t) -> Result<(), Errno> {
    // SAFETY: SIG_DFL or SIG_IGN, never a function.
    if unsafe { libc::signal(signal, action) } == libc::SIG_ERR {
        return Err(last_errno());
    }
    Ok(())
}

pub fn set_disposition(signal: i32, disposition: Disposition) -> Result<(), Errno> {
    let action = match disposition {
        Disposition::Handle => return with_inbox(|inbox| inbox.handle(signal)),
        Disposition::Default => libc::SIG_DFL,
        Disposition::Ignore => libc::SIG_IGN,
    };
    set_action(signal, action)?;
    let waited = INBOX.with_borrow_mut(|slot| match slot {
        Some(inbox) if inbox.handled.contains(&signal) => inbox.forget(signal).map(Some),
        _ => Ok(None),
    })?;
    let Some(had_arrived) = waited else {
        return Ok(());
    };
    // One that came for the handler that is now gone does what it would have done without it.
    if had_arrived && disposition == Disposition::Default {
        kill(id(), signal)?;
    }
    if signal != libc::SIGCHLD {
        Signals::only(signal)?.change_mask(libc::SIG_UNBLOCK)?;
    }
    Ok(())
}

/// The next signal that somebody handles, in the order of their arrival.
pub fn next_signal() -> Option<i32> {
    INBOX.with_borrow_mut(|slot| {
        let inbox = slot.as_mut()?;
        if inbox.handled.is_empty() {
            return None;
        }
        if inbox.arrived.is_empty() {
            inbox.receive();
        }
        inbox.arrived.pop_front()
    })
}

// ── waiting ───────────────────────────────────────────────────────────────

/// Something that [`poll`] can wait for.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Watch {
    Read(i32),
    Write(i32),
    /// The end of a child.
    Exit(i32),
}

impl Watch {
    /// The descriptor to ask for, or for a child none.
    fn descriptor(self) -> Option<libc::pollfd> {
        let (fd, events) = match self {
            Watch::Read(fd) => (fd, libc::POLLIN),
            Watch::Write(fd) => (fd, libc::POLLOUT),
            Watch::Exit(_) => return None,
        };
        Some(libc::pollfd {
            fd,
            events,
            revents: 0,
        })
    }

    fn is_ended_child(&self) -> bool {
        matches!(self, Watch::Exit(pid) if has_ended(*pid))
    }
}

/// Waits until something in `watched` is ready, a handled signal comes, a child ends or
/// `timeout_ms` has passed; a negative one never does. Answers whether something is ready.
pub fn poll(watched: &[Watch], timeout_ms: i32) -> Result<bool, Errno> {
    // Before the look at the children, so that one that ends after it still ends the wait.
    let inbox = INBOX.with_borrow(|slot| slot.as_ref().map(|inbox| inbox.fd));
    if watched.iter().any(Watch::is_ended_child) {
        return Ok(true);
    }
    let mut asked: Vec<_> = watched
        .iter()
        .filter_map(|watch| watch.descriptor())
        .collect();
    let own = asked.len();
    asked.extend(inbox.map(Watch::Read).and_then(Watch::descriptor));
    if poll_descriptors(&mut asked, timeout_ms)? == 0 {
        return Ok(false);
    }
    if asked[own..].iter().any(|inbox| inbox.revents != 0) {
        with_inbox(|inbox| {
            inbox.receive();
            Ok(())
        })?;
    }
    Ok(asked[..own].iter().any(|each| each.revents != 0)
        || watched.iter().any(Watch::is_ended_child))
}

// ── the terminal ──────────────────────────────────────────────────────────

thread_local! {
    /// The settings that the terminal had before its raw mode.
    static COOKED: RefCell<Option<(i32, libc::termios)>> = const { RefCell::new(None) };
}

/// Turns the raw mode of the terminal at `fd` on, or puts back the settings from before.
pub fn set_raw_mode(fd: i32, raw: bool) -> Result<(), Errno> {
    if !raw {
        return restore_terminal();
    }
    let mut settings = MaybeUninit::uninit();
    // SAFETY: room for the settings, which are read only when the call has filled them.
    let mut settings = unsafe {
        checked(libc::tcgetattr(fd, settings.as_mut_ptr()))?;
        settings.assume_init()
    };
    COOKED.with_borrow_mut(|cooked| cooked.get_or_insert((fd, settings)).0);
    // SAFETY: changes the initialized record.
    unsafe { libc::cfmakeraw(&mut settings) };
    // Unlike cfmakeraw, Node leaves output processing on, so "\n" still begins a line.
    settings.c_oflag |= libc::OPOST;
    set_terminal(fd, &settings)
}

/// Does nothing unless the raw mode is on.
pub fn restore_terminal() -> Result<(), Errno> {
    let Some((fd, settings)) = COOKED.take() else {
        return Ok(());
    };
    set_terminal(fd, &settings)
}

fn set_terminal(fd: i32, settings: &libc::termios) -> Result<(), Errno> {
    // SAFETY: an initialized record.
    checked(unsafe { libc::tcsetattr(fd, libc::TCSADRAIN, settings) })?;
    Ok(())
}

#[cfg(test)]
mod tests;

//! Child processes, pipes, waiting and signals, made of the C library's calls. The guest is an
//! ordinary POSIX program here, so this code also runs natively in its unit tests.
//!
//! Signals that have a JavaScript handler, and SIGCHLD, are blocked and read from a `signalfd`.
//! A wait can therefore watch them like any descriptor, and one that comes just before the wait
//! still ends it.
use std::cell::{Cell, RefCell};
use std::collections::VecDeque;
use std::ffi::{CString, NulError};
use std::io;
use std::mem::MaybeUninit;
use std::time::Instant;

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

/// The file that this process runs, with its links followed.
pub fn executable() -> io::Result<String> {
    let path = std::fs::read_link("/proc/self/exe")?;
    Ok(path.to_string_lossy().into_owned())
}

pub fn parent_id() -> i32 {
    // SAFETY: takes nothing and cannot fail.
    unsafe { libc::getppid() }
}

pub fn user_and_group() -> (u32, u32) {
    // SAFETY: neither takes anything, and neither can fail.
    unsafe { (libc::getuid(), libc::getgid()) }
}

/// The kernel's release and version, as `uname` gives them.
pub fn kernel_version() -> (String, String) {
    let mut names = MaybeUninit::<libc::utsname>::zeroed();
    // SAFETY: a record of the right type. All zeroes is one with empty names, so it is whole even
    // when the call fails, and each name ends in a zero.
    let names = unsafe {
        libc::uname(names.as_mut_ptr());
        names.assume_init()
    };
    let text = |name: &[libc::c_char]| {
        let bytes = name.iter().map(|&byte| byte as u8);
        let bytes: Vec<u8> = bytes.take_while(|&byte| byte != 0).collect();
        String::from_utf8_lossy(&bytes).into_owned()
    };
    (text(&names.release), text(&names.version))
}

/// The permissions that new files of this process don't get, replaced by `mask` if there is one.
/// Answers the ones before.
pub fn umask(mask: Option<u32>) -> u32 {
    // SAFETY: takes a number and cannot fail. There is no call that only reads the mask.
    unsafe {
        let before = libc::umask(mask.unwrap_or_default());
        if mask.is_none() {
            libc::umask(before);
        }
        before
    }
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
/// unless [`Program::descriptors`] names it.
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
    if fd <= libc::STDERR_FILENO {
        return read_when_ready(fd, room);
    }
    read_now(fd, room)
}

/// The same for a descriptor that waits by itself, such as a terminal that the program has opened.
pub fn read_when_ready(fd: i32, room: usize) -> Result<Vec<u8>, Errno> {
    if !is_ready(fd, libc::POLLIN)? {
        return Err(libc::EAGAIN);
    }
    read_now(fd, room)
}

fn read_now(fd: i32, room: usize) -> Result<Vec<u8>, Errno> {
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

/// How long and how much [`read_to_end`] reads.
#[derive(Clone, Copy)]
pub struct Bounds {
    pub deadline: Option<Instant>,
    /// Of all pipes together.
    pub bytes: usize,
}

impl Bounds {
    pub const NONE: Bounds = Bounds {
        deadline: None,
        bytes: usize::MAX,
    };

    fn timeout_ms(self) -> i32 {
        let Some(deadline) = self.deadline else {
            return -1;
        };
        let left = deadline.saturating_duration_since(Instant::now());
        // Rounded up, so that a wait does not end just before the deadline.
        left.as_micros().div_ceil(1000).min(i32::MAX as u128) as i32
    }
}

/// Why [`read_to_end`] stopped before the end.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Unfinished {
    TooLate,
    TooLong,
    Failed(Errno),
}

/// What comes from each of `pipes` until all of them have ended. They stay open.
pub fn read_to_end(pipes: &[i32], bounds: Bounds) -> Result<Vec<Vec<u8>>, Unfinished> {
    let mut contents = vec![Vec::new(); pipes.len()];
    let mut open: Vec<usize> = (0..pipes.len()).collect();
    while !open.is_empty() {
        let timeout = bounds.timeout_ms();
        if timeout == 0 {
            return Err(Unfinished::TooLate);
        }
        let watched: Vec<_> = open.iter().map(|&at| Watch::Read(pipes[at])).collect();
        poll(&watched, timeout).map_err(Unfinished::Failed)?;
        let mut left = Vec::with_capacity(open.len());
        for at in open {
            if !append(pipes[at], &mut contents[at]).map_err(Unfinished::Failed)? {
                left.push(at);
            }
        }
        open = left;
        if contents.iter().map(Vec::len).sum::<usize>() > bounds.bytes {
            return Err(Unfinished::TooLong);
        }
    }
    Ok(contents)
}

/// Adds what is there now to `contents`. Answers whether the pipe has ended.
fn append(pipe: i32, contents: &mut Vec<u8>) -> Result<bool, Errno> {
    match read(pipe, READ_BYTES) {
        Ok(bytes) => {
            contents.extend_from_slice(&bytes);
            Ok(bytes.is_empty())
        }
        Err(libc::EAGAIN) => Ok(false),
        Err(errno) => Err(errno),
    }
}

const READ_BYTES: usize = 64 * 1024;

/// Whether `fd` itself is ready for `events`, broken or closed, whatever else has happened.
pub fn is_ready(fd: i32, events: i16) -> Result<bool, Errno> {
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

impl Source {
    /// The descriptor behind it, if descriptor `child` of `children` is another one and may take
    /// its number first.
    fn overwritten(self, child: i32, children: i32) -> Option<i32> {
        match self {
            Source::Descriptor(fd) if fd != child && fd < children => Some(fd),
            _ => None,
        }
    }
}

/// A program to start.
pub struct Program<'a> {
    /// A path, or a bare name to look for in the directories of `search`.
    pub file: &'a str,
    pub search: Option<&'a str>,
    pub argv: &'a [String],
    /// Each as `NAME=value`.
    pub env: &'a [String],
    pub cwd: &'a str,
    /// The descriptors that it gets, from 0 on. It gets no others.
    pub descriptors: &'a [Source],
    /// Begins a session of its own, so signals for this process's group don't reach it.
    pub detached: bool,
}

struct Actions(Box<libc::posix_spawn_file_actions_t>);

impl Actions {
    fn new() -> Result<Actions, Errno> {
        // The C library fills only a part of the record.
        let mut actions = Box::new(MaybeUninit::zeroed());
        // SAFETY: initializes the record it gets, which is all numbers and null pointers before.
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

    fn give(&mut self, sources: &[Source]) -> Result<(), Errno> {
        let children = sources.len() as i32;
        let mut spare = sources.iter().fold(children, |spare, source| match source {
            Source::Descriptor(fd) => spare.max(fd + 1),
            Source::Nothing => spare,
        });
        let mut moved = Vec::with_capacity(sources.len());
        for (child, &source) in (0..).zip(sources) {
            let Some(fd) = source.overwritten(child, children) else {
                moved.push(source);
                continue;
            };
            self.duplicate(fd, spare)?;
            moved.push(Source::Descriptor(spare));
            spare += 1;
        }
        for (child, source) in (0..).zip(moved) {
            self.supply(source, child)?;
        }
        self.close_from(children)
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
        let flags = libc::POSIX_SPAWN_SETSIGMASK | libc::POSIX_SPAWN_SETSIGDEF;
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
    actions.give(program.descriptors)?;
    let attributes = Attributes::new(program.detached)?;
    let terminal = terminal_for(program.descriptors);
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
    note_child(pid, terminal);
    Ok(pid)
}

/// Becomes the program in `file`, with the environment and descriptors of this one. Comes back only
/// when that fails.
pub fn exec(file: &str, argv: &[String]) -> Errno {
    let (Ok(file), Ok(argv)) = (CString::new(file), strings(argv)) else {
        return libc::EINVAL;
    };
    // SAFETY: strings and a list that outlive the call. A path with a slash is not searched for.
    unsafe { libc::execvp(file.as_ptr(), pointers(&argv).as_ptr().cast()) };
    last_errno()
}

/// Becomes the program in `file` as if a parent had started it: of all descriptors it gets the standard
/// streams and those in `kept`, and no signal is blocked. Comes back only when that fails.
pub fn exec_afresh(file: &str, argv: &[String], kept: &[i32]) -> Errno {
    // The new program can do without any of the three, and without this one only as it is.
    restore_terminal();
    leave_descriptors(kept).ok();
    Signals::none().change_mask(libc::SIG_SETMASK).ok();
    exec(file, argv)
}

/// Only the standard streams and `kept` stay open for the next program of this process.
fn leave_descriptors(kept: &[i32]) -> io::Result<()> {
    let mut open = Vec::new();
    for entry in std::fs::read_dir("/proc/self/fd")? {
        open.extend(
            entry?
                .file_name()
                .to_str()
                .and_then(|name| name.parse::<i32>().ok()),
        );
    }
    for fd in open.into_iter().filter(|&fd| fd > libc::STDERR_FILENO) {
        let flag = if kept.contains(&fd) {
            0
        } else {
            libc::FD_CLOEXEC
        };
        // SAFETY: changes a flag of a descriptor number. The one of the list above is closed by now.
        unsafe { libc::fcntl(fd, libc::F_SETFD, flag) };
    }
    Ok(())
}

// `posix_spawnp` with a search path of its own.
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

impl Exit {
    /// The status that a shell gives for it.
    pub fn status(self) -> i32 {
        match self {
            Exit::Code(code) => code,
            Exit::Signal(signal) => 128 + signal,
        }
    }
}

/// Collects child `pid` if it has ended. A second time is ECHILD.
pub fn collect(pid: i32) -> Result<Option<Exit>, Errno> {
    wait_for(pid, libc::WNOHANG)
}

/// Waits for the end of child `pid` and collects it.
pub fn wait(pid: i32) -> Result<Exit, Errno> {
    loop {
        match wait_for(pid, 0) {
            Ok(Some(exit)) => return Ok(exit),
            Ok(None) | Err(libc::EINTR) => {}
            Err(errno) => return Err(errno),
        }
    }
}

fn wait_for(pid: i32, options: i32) -> Result<Option<Exit>, Errno> {
    let mut status = 0;
    // SAFETY: room for the status.
    if checked(unsafe { libc::waitpid(pid, &mut status, options) })? == 0 {
        return Ok(None);
    }
    let exit = if libc::WIFSIGNALED(status) {
        Exit::Signal(libc::WTERMSIG(status))
    } else {
        Exit::Code(libc::WEXITSTATUS(status))
    };
    restore_after(pid, exit);
    Ok(Some(exit))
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

/// Ends this process with SIGABRT, whatever it does with this signal otherwise.
pub fn abort() -> Result<(), Errno> {
    set_disposition(libc::SIGABRT, Disposition::Default)?;
    kill(id(), libc::SIGABRT)
}

// ── signals ───────────────────────────────────────────────────────────────

#[derive(Clone, Copy)]
struct Signals(libc::sigset_t);

impl Signals {
    fn none() -> Signals {
        // The C library fills only a part of a set.
        let mut set = MaybeUninit::zeroed();
        // SAFETY: initializes the set.
        unsafe {
            libc::sigemptyset(set.as_mut_ptr());
            Signals(set.assume_init())
        }
    }

    fn all() -> Signals {
        let mut set = MaybeUninit::zeroed();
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

    fn has(&self, signal: i32) -> Result<bool, Errno> {
        // SAFETY: an initialized set.
        Ok(checked(unsafe { libc::sigismember(&self.0, signal) })? != 0)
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
    held: Option<Held>,
}

/// A signal without a handler that waits for [`release`].
#[derive(Clone, Copy)]
struct Held {
    signal: i32,
    has_come: bool,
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
            held: None,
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
        // Asked for one of these, the mask below would stay as it is and say nothing.
        if matches!(signal, libc::SIGKILL | libc::SIGSTOP) {
            return Err(libc::EINVAL);
        }
        self.watched.add(signal)?;
        Signals::only(signal)?.change_mask(libc::SIG_BLOCK)?;
        set_action(signal, libc::SIG_DFL)?;
        self.update()?;
        self.handled.push(signal);
        self.held = self.held.filter(|held| held.signal != signal);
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
            for record in records[..count as usize].as_chunks::<RECORD_BYTES>().0 {
                self.keep(u32::from_ne_bytes([record[0], record[1], record[2], record[3]]) as i32);
            }
        }
    }

    /// Does nothing for one that somebody handles.
    fn hold(&mut self, signal: i32) -> Result<(), Errno> {
        if self.handled.contains(&signal) {
            return Ok(());
        }
        // Blocked first: otherwise one that comes in between would end the process.
        Signals::only(signal)?.change_mask(libc::SIG_BLOCK)?;
        if !self.watched.has(signal)? {
            self.watched.add(signal)?;
            self.update()?;
        }
        let has_come = false;
        self.held = Some(Held { signal, has_come });
        Ok(())
    }

    fn release(&mut self) -> Result<bool, Errno> {
        if self.held.is_none() {
            return Ok(false);
        }
        self.receive();
        let Some(Held { signal, has_come }) = self.held.take() else {
            return Ok(false);
        };
        Signals::only(signal)?.change_mask(libc::SIG_UNBLOCK)?;
        Ok(has_come)
    }

    fn keep(&mut self, signal: i32) {
        if let Some(held) = self.held.as_mut().filter(|held| held.signal == signal) {
            held.has_come = true;
            return;
        }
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

/// Until [`release`], `signal` doesn't do what it does without a handler. For the time that a program
/// waits in its event loop: while it computes, nobody would ask for a signal.
pub fn hold(signal: i32) -> Result<(), Errno> {
    with_inbox(|inbox| inbox.hold(signal))
}

/// Ends what [`hold`] began. Answers whether the signal came since.
pub fn release() -> Result<bool, Errno> {
    with_inbox(Inbox::release)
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
/// `timeout_ms` has passed; a negative one never does. Answers whether any of the first three
/// happened. It does so for a child or a signal that nobody asked for too: this look has ended
/// with that and says nothing about `watched`, so whoever sleeps next has to look again first.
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
    Ok(true)
}

// ── the terminal ──────────────────────────────────────────────────────────

const STANDARD: [i32; 3] = [libc::STDIN_FILENO, libc::STDOUT_FILENO, libc::STDERR_FILENO];

/// What has to go back to the terminal at the end, and whether anybody can have changed it.
#[derive(Clone, Copy)]
struct Terminal {
    /// At the start of this program.
    given: Option<libc::termios>,
    /// Before the raw mode that this program has turned on, and where it did.
    before_raw: Option<(i32, libc::termios)>,
    /// Whether a raw mode was turned on through a standard descriptor.
    was_raw: bool,
    /// Whether a raw mode or a child can have left the terminal different.
    was_touched: bool,
}

/// The settings of the terminal when child `pid` began.
struct Child {
    pid: i32,
    terminal: libc::termios,
}

thread_local! {
    static TERMINAL: Cell<Terminal> = const {
        Cell::new(Terminal { given: None, before_raw: None, was_raw: false, was_touched: false })
    };
    /// Those that have the terminal and are not collected yet.
    static CHILDREN: RefCell<Vec<Child>> = const { RefCell::new(Vec::new()) };
}

/// Two control characters that no terminal uses. Raw mode is signed here by the program that turned it on.
const SIGNATURE: [usize; 2] = [17, 18];

/// Bun puts the terminal back itself when one of these ends it. Here its parent does.
const RESTORED_AFTER: [i32; 2] = [libc::SIGTERM, libc::SIGINT];

fn sign(settings: &mut libc::termios, pid: i32) {
    let [low, high, ..] = pid.to_le_bytes();
    settings.c_cc[SIGNATURE[0]] = low;
    settings.c_cc[SIGNATURE[1]] = high;
}

fn is_signed_by(settings: &libc::termios, pid: i32) -> bool {
    let [low, high, ..] = pid.to_le_bytes();
    SIGNATURE.map(|place| settings.c_cc[place]) == [low, high]
}

fn note_terminal(change: impl FnOnce(&mut Terminal)) {
    let mut terminal = TERMINAL.get();
    change(&mut terminal);
    TERMINAL.set(terminal);
}

/// Whether `fd` is a terminal. A number that is no open descriptor is none.
#[must_use]
pub fn is_terminal(fd: i32) -> bool {
    // SAFETY: takes any number, and refuses one that is no open descriptor with EBADF.
    unsafe { libc::isatty(fd) == 1 }
}

/// Keeps the settings of the terminal for [`restore_terminal`]. The first of the standard descriptors that is a terminal
/// answers, so a program at a terminal asks the kernel once.
pub fn remember_terminal() {
    let given = STANDARD
        .into_iter()
        .find_map(|fd| terminal_settings(fd).ok());
    note_terminal(|terminal| terminal.given = given);
}

/// What the terminal has before a child with these descriptors begins. Nobody asks the kernel when this program has no
/// terminal, or gives the child none of its own standard descriptors.
fn terminal_for(descriptors: &[Source]) -> Option<libc::termios> {
    TERMINAL.get().given?;
    let mut inherited = descriptors.iter().take(STANDARD.len());
    let settings = inherited.find_map(|source| match source {
        Source::Descriptor(fd) if STANDARD.contains(fd) => terminal_settings(*fd).ok(),
        _ => None,
    })?;
    // The raw mode of a child that is about to end is not what the next one begins with.
    CHILDREN.with_borrow(|children| {
        let owner = children
            .iter()
            .find(|child| is_signed_by(&settings, child.pid));
        Some(owner.map_or(settings, |child| child.terminal))
    })
}

fn note_child(pid: i32, terminal: Option<libc::termios>) {
    note_terminal(|terminal| terminal.was_touched = true);
    if let Some(terminal) = terminal {
        CHILDREN.with_borrow_mut(|children| children.push(Child { pid, terminal }));
    }
}

/// Puts back what the terminal had before child `pid`, if a signal ended the child in raw mode. What another program has
/// changed stays, and so does what a child that ended by itself has left.
fn restore_after(pid: i32, exit: Exit) {
    let child = CHILDREN.with_borrow_mut(|children| {
        let place = children.iter().position(|child| child.pid == pid)?;
        Some(children.swap_remove(place))
    });
    let Some(child) = child else {
        return;
    };
    if !matches!(exit, Exit::Signal(signal) if RESTORED_AFTER.contains(&signal)) {
        return;
    }
    let is_raw = |fd: &i32| terminal_settings(*fd).is_ok_and(|now| is_signed_by(&now, pid));
    if let Some(fd) = STANDARD.into_iter().find(is_raw) {
        put_back(fd, &child.terminal).ok();
    }
}

/// Turns the raw mode of the terminal at `fd` on, or puts back the settings from before.
pub fn set_raw_mode(fd: i32, raw: bool) -> Result<(), Errno> {
    let before = TERMINAL.get().before_raw;
    if !raw {
        let Some((first, settings)) = before else {
            return Ok(());
        };
        note_terminal(|terminal| terminal.before_raw = None);
        // The program may have closed the descriptor that turned it on.
        return set_terminal(first, libc::TCSADRAIN, &settings)
            .or_else(|_| set_terminal(fd, libc::TCSADRAIN, &settings));
    }
    let mut settings = terminal_settings(fd)?;
    note_terminal(|terminal| {
        terminal.before_raw = before.or(Some((fd, settings)));
        terminal.was_raw |= STANDARD.contains(&fd);
        terminal.was_touched = true;
    });
    // SAFETY: changes the initialized record.
    unsafe { libc::cfmakeraw(&mut settings) };
    // Unlike cfmakeraw, Node leaves output processing on, so "\n" still begins a line.
    settings.c_oflag |= libc::OPOST;
    sign(&mut settings, id());
    set_terminal(fd, libc::TCSADRAIN, &settings)
}

/// For the end of the program: as Bun's `bun_restore_stdio`, but the kernel is asked only when this program or a child
/// can have changed something, and the terminal is set only when something is different.
pub fn restore_terminal() {
    let terminal = TERMINAL.get();
    note_terminal(|terminal| terminal.before_raw = None);
    // In `bun x.ts | less` the settings are those of `less` by now. They stay unless this program had its own input raw.
    let is_owner = terminal.was_raw || terminal.was_touched && is_terminal(libc::STDOUT_FILENO);
    let (opened, before_raw) = terminal.before_raw.unzip();
    let Some(settings) = terminal.given.filter(|_| is_owner).or(before_raw) else {
        return;
    };
    // The program may have closed some of them.
    let mut ways = STANDARD.into_iter().chain(opened);
    ways.any(|fd| put_back(fd, &settings).is_ok());
}

fn put_back(fd: i32, settings: &libc::termios) -> Result<(), Errno> {
    let now = terminal_settings(fd)?;
    if is_same(&now, settings) || !is_in_front(fd) {
        return Ok(());
    }
    set_terminal(fd, libc::TCSANOW, settings)
}

/// A program in the background leaves the terminal to the one in front. Where no session has the terminal, nobody is in
/// front.
fn is_in_front(fd: i32) -> bool {
    // SAFETY: take numbers and refuse wrong ones.
    let (front, own) = unsafe { (libc::tcgetpgrp(fd), libc::getpgid(0)) };
    front == own || front < 0
}

fn is_same(one: &libc::termios, other: &libc::termios) -> bool {
    let flags = |of: &libc::termios| [of.c_iflag, of.c_oflag, of.c_cflag, of.c_lflag];
    flags(one) == flags(other) && one.c_cc == other.c_cc
}

fn terminal_settings(fd: i32) -> Result<libc::termios, Errno> {
    let mut settings = MaybeUninit::uninit();
    // SAFETY: room for the settings, which are read only when the call has filled them.
    unsafe {
        checked(libc::tcgetattr(fd, settings.as_mut_ptr()))?;
        Ok(settings.assume_init())
    }
}

/// How many columns and rows the terminal at `fd` has.
pub fn terminal_size(fd: i32) -> Result<(u16, u16), Errno> {
    let mut size = MaybeUninit::<libc::winsize>::uninit();
    // SAFETY: room for the size, which is read only when the call has filled it.
    let size = unsafe {
        checked(libc::ioctl(fd, libc::TIOCGWINSZ, size.as_mut_ptr()))?;
        size.assume_init()
    };
    Ok((size.ws_col, size.ws_row))
}

fn set_terminal(fd: i32, when: i32, settings: &libc::termios) -> Result<(), Errno> {
    // SAFETY: an initialized record.
    checked(unsafe { libc::tcsetattr(fd, when, settings) })?;
    Ok(())
}

#[cfg(test)]
mod tests;

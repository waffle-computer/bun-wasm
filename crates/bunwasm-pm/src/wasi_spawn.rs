//! The part of `bun_spawn` that starts and watches children, over `bunwasm_process`. The package
//! manager has one thread, so children and their output are looked at when its event loop turns.

use core::cell::{Cell, RefCell};
use core::ffi::{CStr, c_char};

use bun_errno::from_errno;
use bun_io::pipe_reader::PosixBufferedReader;
use bun_spawn::process::{
    Argv, Envp, Exited, PosixSpawnOptions, PosixSpawnResult, PosixStdio, Process, Status,
    rusage_zeroed,
};
use bun_spawn::sync::{Options as SyncOptions, Result as SyncResult, Stdio as SyncStdio};
use bun_sys::{Fd, Maybe};
use bunwasm_process::{
    self as process, Bounds, Errno, Exit, Keep, Program, Source, Unfinished, Watch,
};

const MAX_PIPE_READ_BYTES: usize = 64 * 1024;

thread_local! {
    static CHILDREN: RefCell<Vec<*mut Process>> = const { RefCell::new(Vec::new()) };
    static PIPES: RefCell<Vec<(*mut PosixBufferedReader, Fd)>> = const { RefCell::new(Vec::new()) };
    /// Whether a reader got something, or the end, in this turn.
    static HAS_READ: Cell<bool> = const { Cell::new(false) };
}

pub fn has_pending() -> bool {
    !CHILDREN.with_borrow(Vec::is_empty) || !PIPES.with_borrow(Vec::is_empty)
}

/// Tells readers and owners of children what is new. With `blocking`, waits for something new.
pub fn tick(blocking: bool) -> bool {
    if turn() {
        return true;
    }
    if !blocking || !has_pending() {
        return false;
    }
    // A failure only ends the wait early.
    process::poll(&watched(), -1).ok();
    turn()
}

fn turn() -> bool {
    let has_read = read_pipes();
    collect_children() || has_read
}

fn watched() -> Vec<Watch> {
    let pipes = PIPES.with_borrow(|list| -> Vec<_> {
        list.iter()
            .map(|(_, fd)| Watch::Read(fd.native()))
            .collect()
    });
    CHILDREN.with_borrow(|list| {
        // SAFETY: a child in the list stays alive until its exit is reported.
        let children = list
            .iter()
            .map(|&child| Watch::Exit(unsafe { (*child).pid }));
        pipes.into_iter().chain(children).collect()
    })
}

// ── pipes ─────────────────────────────────────────────────────────────────

fn unwatch_pipe(reader: *mut PosixBufferedReader) {
    PIPES.with_borrow_mut(|list| list.retain(|(each, _)| *each != reader));
}

fn read_pipes() -> bool {
    HAS_READ.set(false);
    let readers: Vec<_> =
        PIPES.with_borrow(|list| list.iter().map(|&(reader, _)| reader).collect());
    for reader in readers {
        read_pipe(reader);
    }
    HAS_READ.get()
}

fn read_pipe(reader: *mut PosixBufferedReader) {
    // The callback of a reader before this one may have taken it out.
    if !PIPES.with_borrow(|list| list.iter().any(|&(each, _)| each == reader)) {
        return;
    }
    // SAFETY: a reader in the list is alive, and leaves it before it is dropped.
    if unsafe { (*reader).is_done() } {
        unwatch_pipe(reader);
        return;
    }
    // SAFETY: as above; a callback of the read may take it out of the list.
    unsafe { PosixBufferedReader::read(reader) };
}

#[unsafe(no_mangle)]
pub fn __bun_wasi_pipe_read(fd: Fd, buf: &mut [u8]) -> bun_sys::Result<usize> {
    if buf.is_empty() {
        return Ok(0);
    }
    let bytes = match process::read(fd.native(), buf.len().min(MAX_PIPE_READ_BYTES)) {
        Err(libc::EAGAIN) => return Err(bun_sys::Error::retry().with_fd(fd)),
        other => other,
    };
    HAS_READ.set(true);
    let bytes = bytes.map_err(|errno| failure(errno).with_fd(fd))?;
    buf[..bytes.len()].copy_from_slice(&bytes);
    Ok(bytes.len())
}

#[unsafe(no_mangle)]
pub fn __bun_wasi_pipe_watch(reader: *mut PosixBufferedReader, fd: Fd) {
    PIPES.with_borrow_mut(|list| {
        list.retain(|(each, _)| *each != reader);
        list.push((reader, fd));
    });
}

#[unsafe(no_mangle)]
pub fn __bun_wasi_pipe_unwatch(reader: *mut PosixBufferedReader) {
    unwatch_pipe(reader);
}

#[unsafe(no_mangle)]
pub fn __bun_wasi_pipe_close(fd: Fd) {
    close(fd);
}

fn close(fd: Fd) {
    process::close(fd.native()).ok();
}

// ── children ──────────────────────────────────────────────────────────────

fn failure(errno: Errno) -> bun_sys::Error {
    bun_sys::Error::new(from_errno(errno), bun_sys::Tag::posix_spawn)
}

fn status(exit: Result<Exit, Errno>) -> Status {
    match exit {
        Ok(Exit::Code(code)) => Status::Exited(Exited {
            code: code as u8,
            signal: 0,
        }),
        Ok(Exit::Signal(signal)) => Status::Signaled(signal as u8),
        Err(errno) => Status::Err(failure(errno)),
    }
}

fn collect_children() -> bool {
    let mut ended = Vec::new();
    CHILDREN.with_borrow_mut(|list| {
        list.retain(|&child| {
            // SAFETY: a child in the list stays alive until its exit is reported.
            let (pid, is_known) = unsafe { ((*child).pid, (*child).has_exited()) };
            if is_known {
                return false;
            }
            let Some(exit) = process::collect(pid).transpose() else {
                return true;
            };
            ended.push((child, status(exit)));
            false
        });
    });
    let has_ended = !ended.is_empty();
    for (child, status) in ended {
        // SAFETY: as above, and the callback may drop the child or watch another one.
        unsafe { (*child).on_exit(status, &rusage_zeroed()) };
    }
    has_ended
}

#[unsafe(no_mangle)]
pub fn __bun_wasi_process_watch(process: &mut Process) -> bun_sys::Result<()> {
    let child = core::ptr::from_mut(process);
    CHILDREN.with_borrow_mut(|list| {
        if !list.contains(&child) {
            list.push(child);
        }
    });
    Ok(())
}

#[unsafe(no_mangle)]
pub fn __bun_wasi_process_wait(process: &mut Process, sync_: bool) {
    if process.has_exited() {
        return;
    }
    let exit = if sync_ {
        Some(process::wait(process.pid))
    } else {
        process::collect(process.pid).transpose()
    };
    if let Some(exit) = exit {
        process.on_exit(status(exit), &rusage_zeroed());
    }
}

#[unsafe(no_mangle)]
pub fn __bun_wasi_process_kill(process: &mut Process, signal: u8) -> Maybe<()> {
    process::kill(process.pid, i32::from(signal)).map_err(failure)
}

/// The standard streams of a child and any additional descriptors it inherits.
#[derive(Default)]
struct Streams {
    childs: Vec<Source>,
    /// This process's ends of its pipes, by stream.
    kept: [Option<Fd>; 3],
    /// The child's ends, which only the child keeps.
    handed: Vec<Fd>,
}

impl Streams {
    fn new(options: &PosixSpawnOptions) -> Result<Streams, Errno> {
        let mut streams = Streams::default();
        let standard = [&options.stdin, &options.stdout, &options.stderr];
        for wanted in standard.into_iter().chain(&options.extra_fds) {
            let source = streams.connect(streams.childs.len(), wanted)?;
            streams.childs.push(source);
        }
        Ok(streams)
    }

    fn connect(&mut self, stream: usize, wanted: &PosixStdio) -> Result<Source, Errno> {
        match wanted {
            PosixStdio::Inherit => Ok(Source::Descriptor(stream as i32)),
            PosixStdio::Ignore => Ok(Source::Nothing),
            PosixStdio::Pipe(fd) => Ok(Source::Descriptor(fd.native())),
            // Only standard streams have a known direction. Extra pipes come
            // from the caller as explicit descriptors.
            PosixStdio::Buffer if stream < self.kept.len() => self.pipe(stream),
            _ => Err(libc::ENOTSUP),
        }
    }

    fn pipe(&mut self, stream: usize) -> Result<Source, Errno> {
        let is_input = stream == 0;
        let keep = if is_input { Keep::Write } else { Keep::Read };
        let (read, write) = process::pipe(keep)?;
        let (kept, handed) = if is_input {
            (write, read)
        } else {
            (read, write)
        };
        self.kept[stream] = Some(Fd::from_native(kept));
        self.handed.push(Fd::from_native(handed));
        Ok(Source::Descriptor(handed))
    }

    /// Leaves only what the caller of the spawn gets.
    fn into_kept(mut self) -> [Option<Fd>; 3] {
        core::mem::take(&mut self.kept)
    }
}

impl Drop for Streams {
    fn drop(&mut self) {
        let kept = self.kept.iter().flatten();
        for &fd in kept.chain(&self.handed) {
            close(fd);
        }
    }
}

#[unsafe(no_mangle)]
pub unsafe fn __bun_wasi_spawn_process(
    options: &PosixSpawnOptions,
    argv: Argv,
    envp: Envp,
) -> Result<bun_sys::Result<PosixSpawnResult>, bun_spawn::Error> {
    // SAFETY: the caller's lists of strings.
    let (argv, env) = unsafe { (strings(argv), environment(envp)) };
    Ok(start(options, &argv, &env).map_err(failure))
}

fn start(
    options: &PosixSpawnOptions,
    argv: &[String],
    env: &[String],
) -> Result<PosixSpawnResult, Errno> {
    let streams = Streams::new(options)?;
    let search = std::env::var("PATH").ok();
    let cwd = String::from_utf8_lossy(&options.cwd);
    let pid = process::spawn(&Program {
        file: argv.first().ok_or(libc::EINVAL)?,
        search: search.as_deref(),
        argv,
        env,
        cwd: if cwd.is_empty() { "." } else { &cwd },
        descriptors: &streams.childs,
        detached: false,
    })?;
    let [stdin, stdout, stderr] = streams.into_kept();
    Ok(PosixSpawnResult::from_wasi(pid, stdin, stdout, stderr))
}

#[unsafe(no_mangle)]
pub unsafe fn __bun_wasi_spawn_sync(
    options: &SyncOptions,
    argv: *const *const c_char,
    envp: *const *const c_char,
) -> Result<Maybe<SyncResult>, bun_spawn::Error> {
    let options = PosixSpawnOptions {
        stdin: stream(options.stdin),
        stdout: stream(options.stdout),
        stderr: stream(options.stderr),
        cwd: options.cwd.clone(),
        ..Default::default()
    };
    // SAFETY: the caller's lists of strings.
    let (argv, env) = unsafe { (strings(argv), environment(envp)) };
    Ok(start(&options, &argv, &env)
        .and_then(finish)
        .map_err(failure))
}

fn stream(stdio: SyncStdio) -> PosixStdio {
    match stdio {
        SyncStdio::Inherit => PosixStdio::Inherit,
        SyncStdio::Ignore => PosixStdio::Ignore,
        SyncStdio::Buffer => PosixStdio::Buffer,
        SyncStdio::Pipe(fd) => PosixStdio::Pipe(fd),
    }
}

/// Reads the output of a child to its end and waits for the child.
fn finish(child: PosixSpawnResult) -> Result<SyncResult, Errno> {
    if let Some(stdin) = child.stdin {
        close(stdin);
    }
    let pipes: Vec<_> = [child.stdout, child.stderr].into_iter().flatten().collect();
    let numbers: Vec<_> = pipes.iter().map(|fd| fd.native()).collect();
    let contents = process::read_to_end(&numbers, Bounds::NONE);
    pipes.into_iter().for_each(close);
    let exit = process::wait(child.pid);
    let mut contents = contents.map_err(unreadable)?.into_iter();
    let mut take = |pipe: Option<Fd>| pipe.and_then(|_| contents.next()).unwrap_or_default();
    Ok(SyncResult {
        status: status(exit),
        stdout: take(child.stdout),
        stderr: take(child.stderr),
    })
}

fn unreadable(reason: Unfinished) -> Errno {
    match reason {
        Unfinished::Failed(errno) => errno,
        Unfinished::TooLate | Unfinished::TooLong => libc::EIO,
    }
}

/// # Safety
/// `list` is null or a list of C strings that ends with a null.
unsafe fn strings(list: *const *const c_char) -> Vec<String> {
    if list.is_null() {
        return Vec::new();
    }
    (0..)
        // SAFETY: the caller's, up to the null that ends the list.
        .map(|at| unsafe { *list.add(at) })
        .take_while(|text| !text.is_null())
        // SAFETY: the caller's.
        .map(|text| {
            unsafe { CStr::from_ptr(text) }
                .to_string_lossy()
                .into_owned()
        })
        .collect()
}

/// This process's own environment for a null.
///
/// # Safety
/// As for [`strings`].
unsafe fn environment(list: Envp) -> Vec<String> {
    if list.is_null() {
        return std::env::vars()
            .map(|(name, value)| format!("{name}={value}"))
            .collect();
    }
    // SAFETY: the caller's.
    unsafe { strings(list) }
}

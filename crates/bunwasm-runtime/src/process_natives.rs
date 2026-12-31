//! The process natives of `spawn.ts`, `process.ts` and their neighbours, over `bunwasm_process`.
//! Each answers a number that is not negative, or a negated error number.
use std::rc::Rc;

use bunwasm_process::{self as process, Disposition, Errno, Exit, Keep, Program, Source, Watch};

use crate::State;
use crate::data::{Args, NativeError, NativeResult, Val};
use crate::natives::{Table, write_once_natives};

const DEFAULT_READ_BYTES: f64 = 65536.0;
const MAX_READ_BYTES: f64 = 16.0 * 1024.0 * 1024.0;

/// What a shell says of a process that SIGABRT has ended.
const ABORT_STATUS: i32 = 128 + libc::SIGABRT;

fn refused(errno: Errno) -> Val {
    (-errno).into()
}

fn number(result: Result<i32, Errno>) -> NativeResult {
    Ok(result.map_or_else(refused, Val::from))
}

fn done(result: Result<(), Errno>) -> NativeResult {
    number(result.map(|()| 0))
}

fn pair(first: i32, second: i32) -> Val {
    Val::Array(vec![first.into(), second.into()])
}

fn strings(args: Args<'_>, index: usize) -> Result<Vec<String>, NativeError> {
    let list = args
        .array(index)
        .ok_or_else(|| NativeError::type_error("a list of strings expected"))?;
    (0..list.len())
        .map(|each| Args(list).string(each))
        .collect()
}

/// The descriptors of a child: a number is one of this process, and null leads to nothing.
fn sources(args: Args<'_>, index: usize) -> Result<Vec<Source>, NativeError> {
    let list = Args(args.array(index).unwrap_or(&[]));
    (0..list.0.len())
        .map(|each| match list.get(each) {
            Val::Null => Ok(Source::Nothing),
            _ => list.i32(each).map(Source::Descriptor),
        })
        .collect()
}

/// `procSpawn(file, search, argv, env, cwd, descriptors, detached)`
fn spawn(args: Args<'_>) -> NativeResult {
    number(process::spawn(&Program {
        file: args.str(0)?,
        search: args.opt_str(1),
        argv: &strings(args, 2)?,
        env: &strings(args, 3)?,
        cwd: args.str(4)?,
        descriptors: &sources(args, 5)?,
        detached: args.bool(6),
    }))
}

/// What a subscription of `procPoll` waits for. `runtime.d.ts` has the same numbers.
const READABLE: i32 = 0;
const WRITABLE: i32 = 1;
const CHILD_EXIT: i32 = 2;
/// Two little-endian words: what to wait for, and the descriptor or process.
const SUBSCRIPTION_BYTES: usize = 8;

fn watches(subscriptions: &[u8]) -> Result<Vec<Watch>, NativeError> {
    let word = |bytes: &[u8]| i32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]);
    subscriptions
        .as_chunks::<SUBSCRIPTION_BYTES>()
        .0
        .iter()
        .map(|each| match (word(each), word(&each[4..])) {
            (READABLE, fd) => Ok(Watch::Read(fd)),
            (WRITABLE, fd) => Ok(Watch::Write(fd)),
            (CHILD_EXIT, pid) => Ok(Watch::Exit(pid)),
            _ => Err(NativeError::range_error("unknown subscription")),
        })
        .collect()
}

/// The same words for `procPoll` again.
pub(crate) fn subscriptions(watches: &[Watch]) -> Val {
    let words = |watch: &Watch| match *watch {
        Watch::Read(fd) => [READABLE, fd],
        Watch::Write(fd) => [WRITABLE, fd],
        Watch::Exit(pid) => [CHILD_EXIT, pid],
    };
    let bytes = watches.iter().flat_map(words).flat_map(i32::to_le_bytes);
    Val::Bytes(bytes.collect())
}

fn read(args: Args<'_>) -> NativeResult {
    let room = args.opt_num(1).unwrap_or(DEFAULT_READ_BYTES);
    Ok(
        match process::read(args.i32(0)?, room.clamp(1.0, MAX_READ_BYTES) as usize) {
            Ok(bytes) if bytes.is_empty() => 0.into(),
            Ok(bytes) => Val::Bytes(bytes),
            Err(errno) => refused(errno),
        },
    )
}

fn write(fd: i32, bytes: &[u8]) -> i32 {
    match process::write(fd, bytes) {
        Ok(count) => count as i32,
        Err(errno) => -errno,
    }
}

/// `[0, status]` or `[1, signal]`, EAGAIN while the child runs.
fn wait(args: Args<'_>) -> NativeResult {
    Ok(match process::collect(args.i32(0)?) {
        Ok(Some(Exit::Code(code))) => pair(0, code),
        Ok(Some(Exit::Signal(signal))) => pair(1, signal),
        Ok(None) => refused(libc::EAGAIN),
        Err(errno) => refused(errno),
    })
}

fn pipe(args: Args<'_>) -> NativeResult {
    let keep = if args.bool(0) {
        Keep::Write
    } else {
        Keep::Read
    };
    Ok(process::pipe(keep).map_or_else(refused, |(read, write)| pair(read, write)))
}

/// `signalDisposition(signal, disposition)`, with the numbers of `process.ts`.
fn set_disposition(state: &State, args: Args<'_>) -> NativeResult {
    let disposition = match args.i32(1)? {
        0 => Disposition::Default,
        1 => Disposition::Ignore,
        2 => Disposition::Handle,
        _ => return Err(NativeError::range_error("unknown signal disposition")),
    };
    // A signal that came for a handler ends the process here when its handler goes.
    state.flush();
    done(process::set_disposition(args.i32(0)?, disposition))
}

pub fn install(t: &mut Table, state: &Rc<State>) {
    t.add("processIdentity", |_| {
        Ok(pair(process::id(), process::parent_id()))
    });
    t.add("userIdentity", |_| {
        let (user, group) = process::user_and_group();
        Ok(Val::Array(vec![user.into(), group.into()]))
    });
    t.add("kernelVersion", |_| {
        let (release, version) = process::kernel_version();
        Ok(Val::Array(vec![release.into(), version.into()]))
    });
    t.add("umask", |a| {
        let mask = a.opt_num(0).map(|mask| mask as u32);
        Ok(process::umask(mask).into())
    });
    t.add("procCanRun", |a| Ok(process::can_run(a.str(0)?).into()));
    let st = state.clone();
    t.add("procSpawn", move |a| {
        // What this process has printed comes before what its child prints.
        st.flush();
        spawn(a)
    });
    t.add("procPipe", pipe);
    t.add("procAdopt", |a| done(process::adopt(a.i32(0)?)));
    t.add("procClose", |a| done(process::close(a.i32(0)?)));
    t.add("procRead", read);
    t.add("procWrite", |a| Ok(write(a.i32(0)?, a.bytes(1)?).into()));
    write_once_natives(t, write);
    t.add("procWait", wait);
    let st = state.clone();
    t.add("procKill", move |a| {
        // The signal may be for this process, and end or stop it before the call is over.
        st.flush();
        done(process::kill(a.i32(0)?, a.i32(1)?))
    });
    let st = state.clone();
    t.add("abort", move |_| {
        st.flush();
        let _ = process::abort();
        st.exit(ABORT_STATUS)
    });
    t.add("procPoll", |a| {
        let watched = watches(a.bytes(0)?)?;
        number(process::poll(&watched, a.i32(1)?).map(i32::from))
    });
    let st = state.clone();
    t.add("signalDisposition", move |a| set_disposition(&st, a));
    t.add("nextSignal", |_| {
        Ok(process::next_signal().unwrap_or(0).into())
    });
    t.add("terminalSetRawMode", |a| {
        done(process::set_raw_mode(a.i32(0)?, a.bool(1)))
    });
    t.add("terminalSize", |a| {
        let size = process::terminal_size(a.i32(0)?);
        Ok(size.map_or_else(refused, |(columns, rows)| pair(columns.into(), rows.into())))
    });
}

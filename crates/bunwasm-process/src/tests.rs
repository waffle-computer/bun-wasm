use super::*;
use std::time::Duration;

fn text(value: &str) -> String {
    value.to_owned()
}

fn shell(script: &str, descriptors: &[Source]) -> Result<i32, Errno> {
    spawn(&Program {
        file: "/bin/sh",
        search: None,
        argv: &[text("sh"), text("-c"), text(script)],
        env: &[text("PATH=/bin:/usr/bin"), text("GREETING=hello")],
        cwd: "/",
        descriptors,
        detached: false,
    })
}

const STREAMS: [Source; 3] = [
    Source::Descriptor(0),
    Source::Descriptor(1),
    Source::Descriptor(2),
];

fn end_of(pid: i32) -> Exit {
    wait(pid).expect("a child of this test")
}

/// Everything until the end of the file.
fn drain(fd: i32) -> String {
    let mut all = Vec::new();
    loop {
        match read(fd, 4096) {
            Ok(bytes) if bytes.is_empty() => break,
            Ok(bytes) => all.extend(bytes),
            Err(libc::EAGAIN) => {
                poll(&[Watch::Read(fd)], 1000).expect("a wait");
            }
            Err(errno) => panic!("read: {errno}"),
        }
    }
    close(fd).expect("an open pipe");
    String::from_utf8(all).expect("text")
}

fn output_of(script: &str) -> (String, Exit) {
    let (output, childs) = pipe(Keep::Read).expect("a pipe");
    let pid = shell(
        script,
        &[STREAMS[0], Source::Descriptor(childs), STREAMS[2]],
    )
    .expect("a shell");
    close(childs).expect("an open pipe");
    (drain(output), end_of(pid))
}

#[test]
fn a_child_gets_its_environment_and_directory_and_answers_with_its_status() {
    let (output, exit) = output_of("echo $GREETING; pwd; exit 3");
    assert_eq!(output, "hello\n/\n");
    assert_eq!(exit, Exit::Code(3));
}

#[test]
fn a_signal_that_ends_a_child_is_told_apart_from_a_status() {
    let (_, exit) = output_of("kill -TERM $$");
    assert_eq!(exit, Exit::Signal(libc::SIGTERM));
}

#[test]
fn a_child_is_collected_once() {
    let pid = shell("exit 0", &STREAMS).expect("a shell");
    assert_eq!(end_of(pid), Exit::Code(0));
    assert_eq!(collect(pid), Err(libc::ECHILD));
    assert!(poll(&[Watch::Exit(pid)], 0).expect("a look"));
}

#[test]
fn a_missing_program_and_a_missing_directory_are_errors_of_the_start() {
    let program = |file, cwd| Program {
        file,
        search: None,
        argv: &[],
        env: &[],
        cwd,
        descriptors: &[],
        detached: false,
    };
    assert_eq!(spawn(&program("/no/such/program", "/")), Err(libc::ENOENT));
    assert_eq!(
        spawn(&program("/bin/sh", "/no/such/place")),
        Err(libc::ENOENT)
    );
    assert_eq!(spawn(&program("/bin", "/")), Err(libc::EACCES));
    assert_eq!(spawn(&program("/bin/\0sh", "/")), Err(libc::EINVAL));
}

/// Each pipe gets the number in the child that the other one has here.
#[test]
fn descriptors_that_trade_places_do_not_get_lost() {
    let (first, first_end) = pipe(Keep::Read).expect("a pipe");
    let (second, second_end) = pipe(Keep::Read).expect("a pipe");
    let descriptors: Vec<_> = (0..=first_end.max(second_end))
        .map(|child| match child {
            _ if child == first_end => Source::Descriptor(second_end),
            _ if child == second_end => Source::Descriptor(first_end),
            _ => Source::Nothing,
        })
        .collect();
    let script = format!("echo one >&{first_end}; echo two >&{second_end}");
    let pid = spawn(&Program {
        file: "/bin/bash",
        search: None,
        argv: &[text("bash"), text("-c"), script],
        env: &[],
        cwd: "/",
        descriptors: &descriptors,
        detached: false,
    })
    .expect("a shell");
    close(first_end).expect("open");
    close(second_end).expect("open");
    assert_eq!(drain(first), "two\n");
    assert_eq!(drain(second), "one\n");
    assert_eq!(end_of(pid), Exit::Code(0));
}

#[test]
fn a_child_gets_no_descriptor_that_is_not_named() {
    let (kept, kept_end) = pipe(Keep::Read).expect("a pipe");
    // SAFETY: an inheritable copy, as a file that some library opened.
    let leaked = unsafe { libc::dup(kept_end) };
    let (output, _) = output_of(&format!(
        "(: >&{leaked}) 2>/dev/null && echo open || echo closed"
    ));
    assert_eq!(output, "closed\n");
    for fd in [kept, kept_end, leaked] {
        close(fd).expect("open");
    }
}

#[test]
fn a_stream_that_leads_to_nothing_is_empty_and_takes_everything() {
    let (output, childs) = pipe(Keep::Read).expect("a pipe");
    let script = "read line || echo end >&2; echo lost";
    let descriptors = [Source::Nothing, Source::Nothing, Source::Descriptor(childs)];
    let pid = shell(script, &descriptors).expect("a shell");
    close(childs).expect("open");
    assert_eq!(drain(output), "end\n");
    assert_eq!(end_of(pid), Exit::Code(0));
}

#[test]
fn the_kept_end_of_a_pipe_never_waits() {
    let (input, output) = pipe(Keep::Read).expect("a pipe");
    assert_eq!(read(input, 16), Err(libc::EAGAIN));
    assert!(!poll(&[Watch::Read(input)], 0).expect("a look"));
    assert_eq!(write(output, b"abc"), Ok(3));
    assert!(poll(&[Watch::Read(input)], 1000).expect("a wait"));
    assert_eq!(read(input, 2), Ok(b"ab".to_vec()));
    close(output).expect("open");
    assert_eq!(drain(input), "c");

    let (input, output) = pipe(Keep::Write).expect("a pipe");
    let mut written = 0;
    let refused = loop {
        match write(output, &[0; 65536]) {
            Ok(count) => written += count,
            Err(errno) => break errno,
        }
    };
    assert_eq!(refused, libc::EAGAIN);
    assert!(written > 0);
    close(input).expect("open");
    close(output).expect("open");
}

#[test]
fn two_pipes_are_read_together_within_their_bounds() {
    let (first, first_end) = pipe(Keep::Read).expect("a pipe");
    let (second, second_end) = pipe(Keep::Read).expect("a pipe");
    let limited = |deadline, bytes| {
        let bounds = Bounds { deadline, bytes };
        read_to_end(&[first, second], bounds)
    };
    let soon = Some(Instant::now() + Duration::from_millis(20));
    assert_eq!(limited(soon, usize::MAX), Err(Unfinished::TooLate));
    // More than a pipe holds, so the child waits until somebody has read the first one.
    let script = "head -c 200000 /dev/zero; echo two >&2";
    let descriptors = [first_end, first_end, second_end].map(Source::Descriptor);
    let pid = shell(script, &descriptors).expect("a shell");
    for end in [first_end, second_end] {
        close(end).expect("open");
    }
    let contents = limited(None, usize::MAX).expect("both ends");
    assert_eq!(contents[0].len(), 200_000);
    assert_eq!(contents[1], b"two\n");
    assert_eq!(end_of(pid), Exit::Code(0));
    for end in [first, second] {
        close(end).expect("open");
    }
}

#[test]
fn a_pipe_that_gives_too_much_is_not_read_to_its_end() {
    let (output, childs) = pipe(Keep::Read).expect("a pipe");
    let descriptors = [Source::Nothing, Source::Descriptor(childs), STREAMS[2]];
    let pid = shell("exec cat /dev/zero", &descriptors).expect("a shell");
    close(childs).expect("open");
    let bounds = Bounds {
        deadline: None,
        bytes: 100_000,
    };
    assert_eq!(read_to_end(&[output], bounds), Err(Unfinished::TooLong));
    close(output).expect("open");
    assert_eq!(end_of(pid), Exit::Signal(libc::SIGPIPE));
}

#[test]
fn only_a_file_that_may_run_can_run() {
    assert!(can_run("/bin/sh"));
    assert!(!can_run("/etc"));
    assert!(!can_run("/etc/passwd"));
    assert!(!can_run("/no/such/program"));
}

#[test]
fn a_process_can_ask_for_another_one() {
    let pid = shell("exec sleep 100", &STREAMS).expect("a shell");
    assert_eq!(kill(pid, 0), Ok(()));
    assert_eq!(kill(pid, libc::SIGKILL), Ok(()));
    assert_eq!(end_of(pid), Exit::Signal(libc::SIGKILL));
    assert_eq!(kill(pid, 0), Err(libc::ESRCH));
}

#[test]
fn a_program_that_does_not_start_leaves_this_one_as_it_was() {
    assert_eq!(exec("/no/such/program", &[text("sh")]), libc::ENOENT);
    assert_eq!(exec("/", &[text("sh")]), libc::EACCES);
    assert_eq!(exec("/bin/sh", &[text("s\0h")]), libc::EINVAL);
}

#[cfg(not(target_os = "wasi"))]
#[test]
fn a_process_can_become_another_program() {
    // SAFETY: the child only calls `exec` and ends.
    let pid = unsafe { libc::fork() };
    if pid == 0 {
        exec("/bin/sh", &[text("sh"), text("-c"), text("exit 7")]);
        // SAFETY: ends the child.
        unsafe { libc::_exit(1) };
    }
    assert_eq!(end_of(pid), Exit::Code(7));
}

#[cfg(not(target_os = "wasi"))]
#[test]
fn a_program_that_begins_afresh_gets_only_what_is_kept_and_no_blocked_signal() {
    let (kept, _writer) = pipe(Keep::Read).expect("a pipe");
    let (_reader, dropped) = pipe(Keep::Write).expect("another one");
    // SAFETY: the child only changes itself, calls `exec` and ends.
    let pid = unsafe { libc::fork() };
    if pid == 0 {
        // SAFETY: a number. Without the flag, `exec` alone would hand it on.
        unsafe { libc::fcntl(dropped, libc::F_SETFD, 0) };
        set_disposition(libc::SIGTERM, Disposition::Handle).expect("a handler");
        let look = format!(
            "[ -e /proc/self/fd/{kept} ] && ! [ -e /proc/self/fd/{dropped} ] && kill -TERM $$; exit 1"
        );
        exec_afresh("/bin/sh", &[text("sh"), text("-c"), look], &[kept]);
        // SAFETY: ends the child.
        unsafe { libc::_exit(2) };
    }
    assert_eq!(end_of(pid), Exit::Signal(libc::SIGTERM));
}

/// A guest has one thread, and its tests run one after the other.
#[cfg(target_os = "wasi")]
fn alone(test: fn()) {
    test();
}

/// Runs `test` in a process with one thread, as a guest has. Signals for the whole process would
/// otherwise go to another test's thread, which does not block them.
#[cfg(not(target_os = "wasi"))]
fn alone(test: fn()) {
    // SAFETY: the child runs only `test` and leaves without the parent's exit handlers.
    let pid = unsafe { libc::fork() };
    if pid == 0 {
        let failed = std::panic::catch_unwind(test).is_err();
        // SAFETY: ends the child.
        unsafe { libc::_exit(i32::from(failed)) };
    }
    assert_eq!(end_of(pid), Exit::Code(0));
}

#[test]
fn the_end_of_a_child_ends_a_wait_for_anything_else() {
    alone(|| {
        let (input, _output) = pipe(Keep::Read).expect("a pipe");
        let pid = shell("sleep 0.05", &STREAMS).expect("a shell");
        assert_eq!(poll(&[Watch::Read(input), Watch::Exit(pid)], -1), Ok(true));
        assert_eq!(collect(pid), Ok(Some(Exit::Code(0))));
        // One that nobody asked for says so too, and only the next look is about the pipe.
        let other = shell("sleep 0.05", &STREAMS).expect("a shell");
        assert_eq!(poll(&[Watch::Read(input)], -1), Ok(true));
        end_of(other);
        let looks: Vec<_> = (0..3).map(|_| poll(&[Watch::Read(input)], 0)).collect();
        assert_eq!(looks.last(), Some(&Ok(false)), "two children have ended");
    });
}

#[test]
fn a_handled_signal_waits_for_its_turn() {
    alone(|| {
        set_disposition(libc::SIGUSR1, Disposition::Handle).expect("a handler");
        assert_eq!(next_signal(), None);
        kill(id(), libc::SIGUSR1).expect("a signal");
        kill(id(), libc::SIGUSR1).expect("the same again");
        assert_eq!(poll(&[], -1), Ok(true));
        assert_eq!(next_signal(), Some(libc::SIGUSR1));
        assert_eq!(next_signal(), None);
        kill(id(), libc::SIGUSR1).expect("a signal");
        set_disposition(libc::SIGUSR1, Disposition::Ignore).expect("no handler");
        assert_eq!(next_signal(), None);
        kill(id(), libc::SIGUSR1).expect("ignored");
        let refused = set_disposition(libc::SIGSTOP, Disposition::Handle);
        assert_eq!(refused, Err(libc::EINVAL));
    });
}

#[test]
fn a_held_signal_waits_until_it_is_released() {
    alone(|| {
        for _ in 0..2 {
            hold(libc::SIGINT).expect("a signal to hold");
            assert_eq!(release(), Ok(false));
            hold(libc::SIGINT).expect("a signal to hold");
            kill(id(), libc::SIGINT).expect("a signal");
            assert_eq!(poll(&[], -1), Ok(true), "it ends a wait");
            assert_eq!(next_signal(), None, "nobody handles it");
            assert_eq!(release(), Ok(true));
            assert_eq!(release(), Ok(false));
        }
        set_disposition(libc::SIGINT, Disposition::Handle).expect("a handler");
        hold(libc::SIGINT).expect("nothing to do");
        kill(id(), libc::SIGINT).expect("a signal");
        assert_eq!(release(), Ok(false), "it goes to its handler");
        assert_eq!(next_signal(), Some(libc::SIGINT));
    });
}

#[cfg(not(target_os = "wasi"))]
#[test]
fn a_released_signal_does_its_default() {
    // SAFETY: the child only changes its own signals and ends.
    let pid = unsafe { libc::fork() };
    if pid == 0 {
        hold(libc::SIGINT).expect("a signal to hold");
        release().expect("a held signal");
        kill(id(), libc::SIGINT).expect("a signal");
        // SAFETY: ends the child.
        unsafe { libc::_exit(0) };
    }
    assert_eq!(end_of(pid), Exit::Signal(libc::SIGINT));
}

/// It was read together with another one, and its handler went away before it ran.
#[cfg(not(target_os = "wasi"))]
#[test]
fn a_signal_whose_handler_is_gone_does_its_default() {
    // SAFETY: the child only changes its own signals and ends.
    let pid = unsafe { libc::fork() };
    if pid == 0 {
        for signal in [libc::SIGUSR1, libc::SIGTERM] {
            set_disposition(signal, Disposition::Handle).expect("a handler");
            kill(id(), signal).expect("a signal");
        }
        next_signal();
        set_disposition(libc::SIGTERM, Disposition::Default).expect("no handler");
        // SAFETY: ends the child.
        unsafe { libc::_exit(0) };
    }
    assert_eq!(end_of(pid), Exit::Signal(libc::SIGTERM));
}

#[test]
fn a_child_starts_with_every_signal_at_its_default() {
    alone(|| {
        set_disposition(libc::SIGTERM, Disposition::Handle).expect("a handler");
        set_disposition(libc::SIGPIPE, Disposition::Ignore).expect("ignored");
        for signal in ["TERM", "PIPE"] {
            let (_, exit) = output_of(&format!("kill -{signal} $$; echo still here"));
            assert!(matches!(exit, Exit::Signal(_)), "{signal}: {exit:?}");
        }
    });
}

#[cfg(target_os = "linux")]
#[test]
fn only_an_open_descriptor_can_be_a_terminal() {
    use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
    // SAFETY: takes flags and makes a new descriptor, which nobody else has.
    let terminal = unsafe { OwnedFd::from_raw_fd(libc::posix_openpt(libc::O_RDWR)) };
    let fd = terminal.as_raw_fd();
    assert!(is_terminal(fd));
    let (reader, writer) = pipe(Keep::Read).expect("a pipe");
    assert!(!is_terminal(reader) && !is_terminal(writer));
    close(reader)
        .and(close(writer))
        .expect("both ends are open");
    assert!([reader, -1, 99_999].iter().all(|&fd| !is_terminal(fd)));
}

/// A terminal of its own as the standard descriptors, in a session of its own. Only for a test that is `alone`.
#[cfg(target_os = "linux")]
fn at_a_terminal() {
    use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
    // SAFETY: new descriptors that nobody else has, and a name that outlives its use. The other end stays open.
    unsafe {
        let screen = OwnedFd::from_raw_fd(libc::posix_openpt(libc::O_RDWR | libc::O_NOCTTY));
        let fd = screen.as_raw_fd();
        assert_eq!(libc::grantpt(fd) | libc::unlockpt(fd), 0);
        assert!(libc::setsid() > 0);
        // The first terminal that a session opens becomes its own.
        let terminal = libc::open(libc::ptsname(fd), libc::O_RDWR);
        for standard in STANDARD {
            assert_eq!(libc::dup2(terminal, standard), standard);
        }
        std::mem::forget(screen);
    }
}

#[cfg(target_os = "linux")]
fn stty(change: &str) {
    assert_eq!(
        end_of(shell(&format!("stty {change}"), &STREAMS).expect("a shell")),
        Exit::Code(0)
    );
}

#[cfg(target_os = "linux")]
fn shows_typing() -> bool {
    let settings = terminal_settings(0).expect("a terminal");
    settings.c_lflag & (libc::ECHO | libc::ICANON) == libc::ECHO | libc::ICANON
}

#[cfg(target_os = "linux")]
#[test]
fn the_terminal_gets_back_what_a_child_has_changed() {
    alone(|| {
        at_a_terminal();
        remember_terminal();
        stty("raw -echo");
        assert!(!shows_typing());
        restore_terminal();
        assert!(shows_typing());
    });
}

/// The other one of the pipeline had its raw mode on first.
#[cfg(target_os = "linux")]
#[test]
fn raw_mode_ends_with_the_settings_of_the_start_and_not_with_those_of_another_program() {
    alone(|| {
        at_a_terminal();
        remember_terminal();
        stty("raw -echo");
        set_raw_mode(0, true).expect("a terminal");
        close(0).expect("open");
        restore_terminal();
        // SAFETY: descriptor 1 is open.
        assert_eq!(unsafe { libc::dup2(1, 0) }, 0);
        assert!(shows_typing());
    });
}

#[cfg(target_os = "linux")]
#[test]
fn a_program_that_writes_to_a_pager_leaves_the_settings_of_the_pager() {
    alone(|| {
        at_a_terminal();
        remember_terminal();
        let (_output, pager) = pipe(Keep::Read).expect("a pipe");
        // SAFETY: both are open.
        assert_eq!(unsafe { libc::dup2(pager, 1) }, 1);
        let change = shell("stty raw -echo", &[STREAMS[0], Source::Nothing, STREAMS[2]]);
        assert_eq!(end_of(change.expect("a shell")), Exit::Code(0));
        restore_terminal();
        assert!(!shows_typing());
    });
}

/// As `picker | picker`, where each opens the terminal itself and the second one goes on.
#[cfg(target_os = "linux")]
#[test]
fn a_program_that_opens_the_terminal_leaves_the_raw_mode_of_the_next_in_the_pipeline() {
    alone(|| {
        at_a_terminal();
        remember_terminal();
        stty("raw -echo");
        let (_output, next) = pipe(Keep::Read).expect("a pipe");
        // SAFETY: all are open.
        let opened = unsafe {
            assert_eq!(libc::dup2(next, 1), 1);
            libc::dup(0)
        };
        set_raw_mode(opened, true).expect("a terminal");
        set_raw_mode(opened, false).expect("a terminal");
        restore_terminal();
        assert!(!shows_typing());
    });
}

#[cfg(target_os = "linux")]
#[test]
fn a_program_in_the_background_leaves_the_terminal_to_the_one_in_front() {
    alone(|| {
        at_a_terminal();
        remember_terminal();
        stty("raw -echo");
        // SAFETY: the child ends without the handlers of this process.
        let pid = unsafe { libc::fork() };
        if pid == 0 {
            // SAFETY: a group of its own, which isn't the one in front.
            let moved = unsafe { libc::setpgid(0, 0) };
            restore_terminal();
            // SAFETY: as above.
            unsafe { libc::_exit(moved) };
        }
        assert_eq!(end_of(pid), Exit::Code(0));
        assert!(!shows_typing());
        restore_terminal();
        assert!(shows_typing());
    });
}

/// A child that turns raw mode on, if `is_raw`, and is then ended by `signal`, or ends by itself.
#[cfg(target_os = "linux")]
fn child_at_the_terminal(is_raw: bool, signal: Option<i32>) -> Exit {
    let terminal = terminal_for(&STREAMS);
    // SAFETY: the child ends without the handlers of this process.
    let pid = unsafe { libc::fork() };
    if pid == 0 {
        if is_raw {
            set_raw_mode(0, true).expect("a terminal");
        }
        if let Some(signal) = signal {
            kill(id(), signal).expect("a signal");
        }
        // SAFETY: as above.
        unsafe { libc::_exit(0) };
    }
    note_child(pid, terminal);
    wait(pid).expect("a child")
}

#[cfg(target_os = "linux")]
#[test]
fn a_raw_child_that_a_signal_ends_gives_the_terminal_back() {
    alone(|| {
        at_a_terminal();
        remember_terminal();
        // As in `runner | cat`.
        let (_output, next) = pipe(Keep::Read).expect("a pipe");
        // SAFETY: both are open.
        assert_eq!(unsafe { libc::dup2(next, 1) }, 1);
        for signal in RESTORED_AFTER {
            let exit = child_at_the_terminal(true, Some(signal));
            assert_eq!(exit, Exit::Signal(signal));
            assert!(shows_typing());
        }
        assert!(CHILDREN.with_borrow(Vec::is_empty));
    });
}

#[cfg(target_os = "linux")]
#[test]
fn a_child_that_ends_by_itself_leaves_the_terminal_as_it_made_it() {
    alone(|| {
        at_a_terminal();
        remember_terminal();
        assert_eq!(child_at_the_terminal(true, None), Exit::Code(0));
        assert!(!shows_typing());
    });
}

/// The pager is a program of ours too, and has turned its raw mode on while the child ran.
#[cfg(target_os = "linux")]
#[test]
fn a_killed_child_without_raw_mode_leaves_that_of_a_pager() {
    alone(|| {
        at_a_terminal();
        remember_terminal();
        let terminal = terminal_for(&STREAMS);
        let child = shell("read line", &STREAMS).expect("a shell");
        note_child(child, terminal);
        set_raw_mode(0, true).expect("a terminal");
        kill(child, libc::SIGTERM).expect("a child");
        assert_eq!(wait(child), Ok(Exit::Signal(libc::SIGTERM)));
        assert!(!shows_typing());
    });
}

#[cfg(target_os = "linux")]
#[test]
fn a_raw_parent_stays_raw_after_a_killed_child() {
    alone(|| {
        at_a_terminal();
        remember_terminal();
        set_raw_mode(0, true).expect("a terminal");
        child_at_the_terminal(true, Some(libc::SIGTERM));
        let now = terminal_settings(0).expect("a terminal");
        assert!(!shows_typing() && is_signed_by(&now, id()));
        set_raw_mode(0, false).expect("a terminal");
        assert!(shows_typing());
    });
}

/// As a tool that starts the new version of a program before the old one is gone.
#[cfg(target_os = "linux")]
#[test]
fn the_next_child_does_not_begin_with_the_raw_mode_of_the_last_one() {
    alone(|| {
        at_a_terminal();
        remember_terminal();
        let first = terminal_for(&STREAMS).expect("a terminal");
        note_child(id(), Some(first));
        set_raw_mode(0, true).expect("a terminal");
        let second = terminal_for(&STREAMS).expect("a terminal");
        assert!(is_same(&first, &second));
    });
}

#[cfg(target_os = "linux")]
#[test]
fn a_parent_in_the_background_leaves_the_terminal_after_a_killed_child() {
    alone(|| {
        at_a_terminal();
        remember_terminal();
        // SAFETY: the child ends without the handlers of this process.
        let pid = unsafe { libc::fork() };
        if pid == 0 {
            // A program in the background can change the settings when it ignores SIGTTOU.
            set_disposition(libc::SIGTTOU, Disposition::Ignore).expect("ignored");
            // SAFETY: a group of its own, which isn't the one in front.
            let moved = unsafe { libc::setpgid(0, 0) };
            child_at_the_terminal(true, Some(libc::SIGTERM));
            let code = moved + i32::from(shows_typing());
            // SAFETY: as above.
            unsafe { libc::_exit(code) };
        }
        assert_eq!(end_of(pid), Exit::Code(0));
    });
}

#[cfg(target_os = "linux")]
#[test]
fn a_child_with_pipes_has_no_terminal_to_ask_about() {
    alone(|| {
        at_a_terminal();
        assert!(terminal_for(&STREAMS).is_none());
        remember_terminal();
        assert!(terminal_for(&STREAMS).is_some());
        assert!(terminal_for(&[Source::Nothing, Source::Descriptor(5), Source::Nothing]).is_none());
    });
}

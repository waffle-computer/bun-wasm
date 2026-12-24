use super::*;

fn text(value: &str) -> String {
    value.to_owned()
}

fn shell(script: &str, bindings: &[Binding]) -> Result<i32, Errno> {
    spawn(&Program {
        file: "/bin/sh",
        search: None,
        argv: &[text("sh"), text("-c"), text(script)],
        env: &[text("PATH=/bin:/usr/bin"), text("GREETING=hello")],
        cwd: "/",
        bindings,
        detached: false,
    })
}

const OUTPUT: i32 = 1;

fn to_child(child: i32, parent: i32) -> Binding {
    let source = Source::Descriptor(parent);
    Binding { child, source }
}

fn wait_for(pid: i32) -> Exit {
    loop {
        if let Some(exit) = collect(pid).expect("a child of this test") {
            return exit;
        }
        poll(&[Watch::Exit(pid)], 10).expect("a wait");
    }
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
    let pid = shell(script, &[to_child(OUTPUT, childs)]).expect("a shell");
    close(childs).expect("an open pipe");
    (drain(output), wait_for(pid))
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
    let pid = shell("exit 0", &[]).expect("a shell");
    assert_eq!(wait_for(pid), Exit::Code(0));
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
        bindings: &[],
        detached: false,
    };
    assert_eq!(spawn(&program("/no/such/program", "/")), Err(libc::ENOENT));
    assert_eq!(
        spawn(&program("/bin/sh", "/no/such/place")),
        Err(libc::ENOENT)
    );
    assert_eq!(spawn(&program("/etc", "/")), Err(libc::EACCES));
    assert_eq!(spawn(&program("/bin/\0sh", "/")), Err(libc::EINVAL));
}

/// Each pipe gets the number in the child that the other one has here.
#[test]
fn descriptors_that_trade_places_do_not_get_lost() {
    let (first, first_end) = pipe(Keep::Read).expect("a pipe");
    let (second, second_end) = pipe(Keep::Read).expect("a pipe");
    let bindings: Vec<_> = (0..=first_end.max(second_end))
        .map(|child| match child {
            _ if child == first_end => to_child(child, second_end),
            _ if child == second_end => to_child(child, first_end),
            _ => to_child(child, 0),
        })
        .collect();
    let script = format!("echo one >&{first_end}; echo two >&{second_end}");
    let pid = spawn(&Program {
        file: "/bin/bash",
        search: None,
        argv: &[text("bash"), text("-c"), script],
        env: &[],
        cwd: "/",
        bindings: &bindings,
        detached: false,
    })
    .expect("a shell");
    close(first_end).expect("open");
    close(second_end).expect("open");
    assert_eq!(drain(first), "two\n");
    assert_eq!(drain(second), "one\n");
    assert_eq!(wait_for(pid), Exit::Code(0));
}

#[test]
fn a_child_gets_no_descriptor_that_is_not_bound() {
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
    let nothing = |child| Binding {
        child,
        source: Source::Nothing,
    };
    let (output, childs) = pipe(Keep::Read).expect("a pipe");
    let script = "read line || echo end >&2; echo lost";
    let bindings = [nothing(0), nothing(OUTPUT), to_child(2, childs)];
    let pid = shell(script, &bindings).expect("a shell");
    close(childs).expect("open");
    assert_eq!(drain(output), "end\n");
    assert_eq!(wait_for(pid), Exit::Code(0));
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
fn only_a_file_that_may_run_can_run() {
    assert!(can_run("/bin/sh"));
    assert!(!can_run("/etc"));
    assert!(!can_run("/etc/passwd"));
    assert!(!can_run("/no/such/program"));
}

#[test]
fn a_process_can_ask_for_another_one() {
    let pid = shell("exec sleep 100", &[]).expect("a shell");
    assert_eq!(kill(pid, 0), Ok(()));
    assert_eq!(kill(pid, libc::SIGKILL), Ok(()));
    assert_eq!(wait_for(pid), Exit::Signal(libc::SIGKILL));
    assert_eq!(kill(pid, 0), Err(libc::ESRCH));
}

/// Runs `test` in a process with one thread, as a guest has. Signals for the whole process would
/// otherwise go to another test's thread, which does not block them.
fn alone(test: fn()) {
    // SAFETY: the child runs only `test` and leaves without the parent's exit handlers.
    let pid = unsafe { libc::fork() };
    if pid == 0 {
        let failed = std::panic::catch_unwind(test).is_err();
        // SAFETY: ends the child.
        unsafe { libc::_exit(i32::from(failed)) };
    }
    assert_eq!(wait_for(pid), Exit::Code(0));
}

#[test]
fn the_end_of_a_child_ends_a_wait_for_anything_else() {
    alone(|| {
        let (input, _output) = pipe(Keep::Read).expect("a pipe");
        let pid = shell("sleep 0.05", &[]).expect("a shell");
        assert_eq!(poll(&[Watch::Read(input), Watch::Exit(pid)], -1), Ok(true));
        assert_eq!(collect(pid), Ok(Some(Exit::Code(0))));
        shell("sleep 0.05", &[]).expect("a shell");
        assert_eq!(poll(&[Watch::Read(input)], -1), Ok(false));
    });
}

#[test]
fn a_handled_signal_waits_for_its_turn() {
    alone(|| {
        set_disposition(libc::SIGUSR1, Disposition::Handle).expect("a handler");
        assert_eq!(next_signal(), None);
        kill(id(), libc::SIGUSR1).expect("a signal");
        kill(id(), libc::SIGUSR1).expect("the same again");
        assert_eq!(poll(&[], -1), Ok(false));
        assert_eq!(next_signal(), Some(libc::SIGUSR1));
        assert_eq!(next_signal(), None);
        kill(id(), libc::SIGUSR1).expect("a signal");
        set_disposition(libc::SIGUSR1, Disposition::Ignore).expect("no handler");
        assert_eq!(next_signal(), None);
        kill(id(), libc::SIGUSR1).expect("ignored");
    });
}

/// It was read together with another one, and its handler went away before it ran.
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
    assert_eq!(wait_for(pid), Exit::Signal(libc::SIGTERM));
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

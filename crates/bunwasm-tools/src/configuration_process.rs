//! Evaluates configuration programs of the tools in a Bun of their own.
use std::collections::HashMap;
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
use std::time::{Duration, Instant};

use bunwasm_process::{self as process, Bounds, Errno, Exit, Keep, Program, Source, Unfinished};

const TIME_LIMIT: Duration = Duration::from_secs(5);
const OUTPUT_LIMIT: usize = 8 * 1024 * 1024;

/// What the program `source` prints, or what it says about its failure.
pub(super) fn run(
    source: &str,
    cwd: &str,
    variables: HashMap<String, String>,
) -> Result<Vec<u8>, Vec<u8>> {
    let executable = configuration_executable(variables.get("PATH").map(String::as_str));
    let env: Vec<_> = variables
        .iter()
        .map(|(name, value)| format!("{name}={value}"))
        .collect();
    let program = Program {
        file: executable,
        search: None,
        argv: &[executable, "--no-install", "-e", source].map(str::to_owned),
        env: &env,
        cwd,
        descriptors: &[],
        detached: false,
    };
    evaluate(&program, Instant::now() + TIME_LIMIT)
}

fn configuration_executable(path: Option<&str>) -> &'static str {
    match path.and_then(|value| value.split(':').next()) {
        Some("/opt/bun/quickjs/bin") => "/opt/bun/quickjs/bin/bun",
        Some("/opt/bun/jsc/bin") => "/opt/bun/jsc/bin/bun",
        _ => "/bin/bun",
    }
}

fn evaluate(program: &Program<'_>, deadline: Instant) -> Result<Vec<u8>, Vec<u8>> {
    let failed = |errno| failure("Could not run a configuration process", errno);
    let mut child = Child::start(program).map_err(failed)?;
    let bounds = Bounds {
        deadline: Some(deadline),
        bytes: OUTPUT_LIMIT,
    };
    let [output, errors] = child.output(bounds).map_err(|reason| match reason {
        Unfinished::TooLate => b"Configuration evaluation exceeded 5 seconds".to_vec(),
        Unfinished::TooLong => {
            b"Configuration evaluation exceeded 8 MiB of combined stdout and stderr".to_vec()
        }
        Unfinished::Failed(errno) => failed(errno),
    })?;
    match child.end().map_err(failed)? {
        Exit::Code(0) => Ok(output),
        _ => Err(errors),
    }
}

fn failure(context: &str, errno: Errno) -> Vec<u8> {
    let reason = std::io::Error::from_raw_os_error(errno);
    format!("{context}: {reason}").into_bytes()
}

/// A program without input whose output this process reads. Ends together with this value.
struct Child {
    pid: Option<i32>,
    output: [OwnedFd; 2],
}

impl Child {
    fn start(program: &Program<'_>) -> Result<Child, Errno> {
        let (output, output_end) = pipe()?;
        let (errors, errors_end) = pipe()?;
        let descriptors = [
            Source::Nothing,
            Source::Descriptor(output_end.as_raw_fd()),
            Source::Descriptor(errors_end.as_raw_fd()),
        ];
        let pid = process::spawn(&Program {
            descriptors: &descriptors,
            ..*program
        })?;
        Ok(Child {
            pid: Some(pid),
            output: [output, errors],
        })
    }

    fn output(&self, bounds: Bounds) -> Result<[Vec<u8>; 2], Unfinished> {
        let pipes = self.output.each_ref().map(AsRawFd::as_raw_fd);
        let contents = process::read_to_end(&pipes, bounds)?;
        Ok(contents.try_into().expect("one for each pipe"))
    }

    fn end(&mut self) -> Result<Exit, Errno> {
        self.pid.take().map_or(Err(libc::ECHILD), process::wait)
    }
}

impl Drop for Child {
    fn drop(&mut self) {
        if let Some(pid) = self.pid {
            process::kill(pid, libc::SIGKILL).ok();
            self.end().ok();
        }
    }
}

fn pipe() -> Result<(OwnedFd, OwnedFd), Errno> {
    let (read, write) = process::pipe(Keep::Read)?;
    // SAFETY: both are new, and nothing else closes them.
    Ok(unsafe { (OwnedFd::from_raw_fd(read), OwnedFd::from_raw_fd(write)) })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn script(source: &str, limit: Duration) -> Result<Vec<u8>, Vec<u8>> {
        let program = Program {
            file: "/bin/sh",
            search: None,
            argv: &["sh", "-c", source].map(str::to_owned),
            env: &[
                "PATH=/bin:/usr/bin".to_owned(),
                "VALUE=child only".to_owned(),
            ],
            cwd: "/usr",
            descriptors: &[],
            detached: false,
        };
        evaluate(&program, Instant::now() + limit)
    }

    #[test]
    fn a_program_answers_with_what_it_prints() {
        let answer = script("cat; pwd; echo $VALUE; echo ignored >&2", TIME_LIMIT);
        assert_eq!(answer, Ok(b"/usr\nchild only\n".to_vec()));
    }

    #[test]
    fn a_program_that_fails_answers_with_its_errors() {
        for end in ["exit 2", "kill -9 $$"] {
            let source = format!("echo partial; echo bad config >&2; {end}");
            assert_eq!(script(&source, TIME_LIMIT), Err(b"bad config\n".to_vec()));
        }
    }

    #[test]
    fn a_program_that_does_not_end_is_ended() {
        let answer = script("echo started; exec sleep 100", Duration::from_millis(50));
        let reason = b"Configuration evaluation exceeded 5 seconds";
        assert_eq!(answer, Err(reason.to_vec()));
    }

    #[test]
    fn both_streams_share_one_limit() {
        let half = OUTPUT_LIMIT / 2 + 1;
        let source = format!("head -c {half} /dev/zero; head -c {half} /dev/zero >&2");
        let reason = b"Configuration evaluation exceeded 8 MiB of combined stdout and stderr";
        assert_eq!(script(&source, TIME_LIMIT), Err(reason.to_vec()));
        let half = OUTPUT_LIMIT / 2;
        let source = format!("head -c {half} /dev/zero; head -c {half} /dev/zero >&2");
        assert_eq!(script(&source, TIME_LIMIT).map(|all| all.len()), Ok(half));
    }

    #[test]
    fn a_program_that_cannot_start_says_why() {
        let missing = Program {
            file: "/no/such/bun",
            search: None,
            argv: &[],
            env: &[],
            cwd: "/",
            descriptors: &[],
            detached: false,
        };
        let answer = evaluate(&missing, Instant::now() + TIME_LIMIT).unwrap_err();
        let text = String::from_utf8(answer).unwrap();
        assert!(text.contains("No such file or directory"), "{text}");
    }

    #[test]
    fn the_engine_of_the_shell_runs_the_configuration() {
        for (path, executable) in [
            (Some("/bin:/usr/bin"), "/bin/bun"),
            (
                Some("/opt/bun/quickjs/bin:/bin"),
                "/opt/bun/quickjs/bin/bun",
            ),
            (Some("/opt/bun/jsc/bin:/bin"), "/opt/bun/jsc/bin/bun"),
            (None, "/bin/bun"),
        ] {
            assert_eq!(configuration_executable(path), executable);
        }
    }
}

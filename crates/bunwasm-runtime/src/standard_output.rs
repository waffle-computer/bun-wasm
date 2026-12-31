//! Standard output with a buffer that only collects bursts. A signal can end this process at any
//! moment, and what is still in the buffer then is lost, while Bun on Linux writes each line at
//! once. A write of its own costs a line two to three times as much, which a program notices
//! when it prints thousands of them, so only those share one.

use std::io::{self, BufWriter, Write};
use std::time::{Duration, Instant};

const CAPACITY: usize = 16 * 1024;
/// How many writes in a row leave at once. A program that prints more is in a burst.
const AT_ONCE: u32 = 64;
/// Longer than this nothing waits in a burst for the next write.
const LONGEST_WAIT: Duration = Duration::from_millis(5);

pub(crate) struct StandardOutput<W: Write> {
    writer: BufWriter<W>,
    at_once: u32,
    flushed: Instant,
}

impl<W: Write> StandardOutput<W> {
    pub(crate) fn new(out: W) -> StandardOutput<W> {
        StandardOutput {
            writer: BufWriter::with_capacity(CAPACITY, out),
            at_once: AT_ONCE,
            flushed: Instant::now(),
        }
    }

    /// Fails only when the buffer is full and can't be emptied. Whoever wants to know at once
    /// whether anybody reads this calls [`flush`](Self::flush).
    pub(crate) fn write(&mut self, bytes: &[u8]) -> io::Result<()> {
        self.writer.write_all(bytes)?;
        if self.at_once == 0 {
            if self.flushed.elapsed() < LONGEST_WAIT {
                return Ok(());
            }
            self.at_once = AT_ONCE;
        }
        self.at_once -= 1;
        let _ = self.flush();
        Ok(())
    }

    pub(crate) fn flush(&mut self) -> io::Result<()> {
        if self.writer.buffer().is_empty() {
            return Ok(());
        }
        self.flushed = Instant::now();
        self.writer.flush()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;
    use std::rc::Rc;

    /// Keeps each write that arrives.
    #[derive(Clone, Default)]
    struct Pipe(Rc<RefCell<Vec<String>>>);

    impl Write for Pipe {
        fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
            let text = String::from_utf8(bytes.to_vec()).unwrap();
            self.0.borrow_mut().push(text);
            Ok(bytes.len())
        }
        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    struct Closed;

    impl Write for Closed {
        fn write(&mut self, _: &[u8]) -> io::Result<usize> {
            Err(io::ErrorKind::BrokenPipe.into())
        }
        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    #[test]
    fn a_line_leaves_at_once() {
        let pipe = Pipe::default();
        let mut out = StandardOutput::new(pipe.clone());
        out.write(b"one\n").unwrap();
        out.write(b"two\n").unwrap();
        assert_eq!(*pipe.0.borrow(), ["one\n", "two\n"]);
    }

    #[test]
    fn a_burst_shares_its_writes_and_nothing_is_lost() {
        let pipe = Pipe::default();
        let mut out = StandardOutput::new(pipe.clone());
        for _ in 0..AT_ONCE {
            out.write(b"a\n").unwrap();
        }
        // As if the last of these had just left, however slow this machine is.
        out.flushed = Instant::now() + Duration::from_secs(60);
        out.write(b"b\n").unwrap();
        out.write(b"c\n").unwrap();
        assert_eq!(pipe.0.borrow().len(), AT_ONCE as usize);
        out.flush().unwrap();
        assert_eq!(pipe.0.borrow().last().unwrap(), "b\nc\n");
    }

    #[test]
    fn after_a_burst_lines_leave_at_once_again() {
        let pipe = Pipe::default();
        let mut out = StandardOutput::new(pipe.clone());
        out.at_once = 0;
        out.flushed = Instant::now().checked_sub(LONGEST_WAIT).unwrap();
        out.write(b"later\n").unwrap();
        assert_eq!(*pipe.0.borrow(), ["later\n"]);
        assert_eq!(out.at_once, AT_ONCE - 1);
    }

    #[test]
    fn only_a_flush_tells_that_nobody_reads() {
        let mut out = StandardOutput::new(Closed);
        out.write(b"lost\n").unwrap();
        assert_eq!(out.flush().unwrap_err().kind(), io::ErrorKind::BrokenPipe);
    }
}

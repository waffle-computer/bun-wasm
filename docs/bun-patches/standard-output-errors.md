# Standard output errors

Class **Host feature**. The adapters in `crates/bunwasm-runtime/src/natives.rs`, `src/js/spawn.ts` and `src/js/process.ts` are original code. They copy no Bun or Node implementation.

Rust output natives return write errors with Node-style `EPIPE`, errno `-32`, and
syscall `write`. The synchronous process writers emit their stream's `error` event.
Failed writes in one batch share the first error object and one stream error event.
All pending write callbacks receive that error on the next tick. The event runs
after ticks scheduled by those callbacks. During failure and callbacks, `writable`
is false; it resets to true before their ticks and the event. `destroyed` stays false,
matching Node v26.7.0's standard-stream reset. A later failure starts a new batch.
An unhandled error ends the guest with status 1. A listener can handle the error.

## When output leaves

`write_stdout` in `src/lib.rs` hands every write to the kernel at once, as Bun on Linux does. Nothing waits in the
program, so a signal takes no line with it, and lines come in order with those of a child, of standard error and of
whoever hears from the program over a channel. The `io::stdout()` of Rust isn't used, because it can keep what follows
the last line break.

The console ignores every error of a write, on both streams and however much a program prints, as in Bun: a closed
pipe, a full device, a descriptor that can't be written. So a program that never stops printing doesn't end when its
reader leaves, and whoever started it has to stop it, as on Linux. Only `console.write` throws the error.
`process.stdout` and `process.stderr` report the first one as above. The fixture `pipe-closed-output` checks this with
20,000 short lines, 40 of 64 KiB and one of 1 MiB, whose results come from Bun on Linux.

There was a buffer that let the lines of a burst share writes. It lost the last of them when no other write followed.
Without it a line costs 1 to 2 µs more. The time of 100,000 `console.log` calls with a short line, in ms, as the
range of four runs (three on Linux) on one computer:

| Output to | | Chromium | Firefox | WebKit | Bun on Linux |
| --- | --- | --- | --- | --- | --- |
| a file | at once | 135–163 | 200–216 | 179–226 | 81–128 |
| | shared writes | 53–71 | 124–152 | 84–102 | |
| a pipe | at once | 165–200 | 196–313 | 239–288 | 58–168 |
| | shared writes | 61–70 | 126–134 | 92–104 | |
| the terminal | at once | 166–225 | 377–488 | 235–360 | 87–104 |
| | shared writes | 67–76 | 184–248 | 134–230 | |

A build log of 2,000 lines takes 2 to 6 ms longer.

`process.abort` ends the process with SIGABRT, and throws in a worker as in Bun. The fixture `signal-keeps-output`
compares the ends by a signal with Linux, and `output-at-once` the order of a program's lines with its messages, its
children and its standard error.

The terminal on the page has no pipe reader to close. A parent process can cancel a child's output reader. The [closed-pipe fixture](../../tests/fixtures/pipe-closed-child/index.ts) checks both stdout and stderr with listeners, callbacks and synchronous writes.

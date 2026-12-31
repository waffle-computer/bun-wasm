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

`src/standard_output.rs` writes a line at once, as Bun on Linux does, so a signal that ends the program takes
nothing with it. From the ninth write in a row on, writes share a buffer of 16 KiB. It is written when it is full,
at the end of a turn of the event loop, and by the first write that comes 5 ms or more after the last one left. After that
lines leave at once again. Without the buffer a line of a burst costs two to three times as much. What is left of a
burst when a signal comes from outside, while the program works on without printing, is still lost.

`process.kill`, `process.abort`, the removal of a signal's handler, the start of a child and every exit write the
buffer first. `process.abort` ends the process with SIGABRT,
and throws in a worker as in Bun. The fixture `signal-keeps-output` compares all of these with Linux.

The terminal on the page has no pipe reader to close. A parent process can cancel a child's output reader. The [closed-pipe fixture](../../tests/fixtures/pipe-closed-child/index.ts) checks both stdout and stderr with listeners, callbacks and synchronous writes.

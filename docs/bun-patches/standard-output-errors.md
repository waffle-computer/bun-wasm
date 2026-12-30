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

The terminal on the page has no pipe reader to close. A parent process can cancel a child's output reader. The [closed-pipe fixture](../../tests/fixtures/pipe-closed-child/index.ts) checks both stdout and stderr with listeners, callbacks and synchronous writes.

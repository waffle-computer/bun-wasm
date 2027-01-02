# process.memoryUsage heapUsed and the stdio accessors

| Local source | Classification | Upstream source |
| --- | --- | --- |
| `crates/bunwasm-runtime/src/js/console.ts` `console._stdout` and `console._stderr`, `process.ts` `guardedStdio` and the `stdin`, `stdout` and `stderr` accessors | Original adapter | None |

Bun's `process.memoryUsage().heapUsed` is the live heap size that JavaScriptCore measured at the end of the most recent collection, and the whole heap before the first one; `Bun.gc(true)` and `bun:jsc` return the figure their own collection measured. JavaScriptCore does this natively. Shared JavaScript is unchanged. The Browser engine reports the page's own counters.

`console._stdout` and `console._stderr` are built on first use, as in Bun, so starting a program no longer creates `process.stdout` and `process.stderr`. Bun's stdio accessors do not crash once the global `process` is replaced (`process = null`). A stream that was already made is returned as before. One that is not made yet fails: the error goes to the uncaught exception handlers (Bun reports it the same way) and the read gives `undefined`.

## postMessageToThread

Upstream: Bun `src/js/internal/worker/messaging.ts`, revision `a7733435cf40429e3b35c36072769df2052b80f1`.

`worker_messaging.ts` is `worker_threads.postMessageToThread`, with Bun's checks, timeout and errors. Bun gives each
thread a port to the main thread. Here the message goes over the route that the main thread already keeps to every
worker, and the result returns on it.

A message waits until the worker's code has run up to its first wait, so that it meets the listeners that the code
installs, and a top-level `await` may itself wait for the message. `internal.entryStarted` marks that moment for a file,
for `eval` and for a data URL, and `internal.entryFailed` the moment that the code throws or turns out not to parse,
before the error is reported. The value is encoded before anything waits for an answer, so one that can't be copied
fails once and leaves no timer. The main thread knows every thread, so a message of its own for one that isn't there
fails before the value is taken, and a buffer that would have gone along stays usable. A worker learns it only from the
answer, and has given the buffer away by then. Bun has the same difference.

The main thread remembers each message that it passed on until the answer comes. When a worker ends, whether by a failed
start, its own exit, `terminate()` or a crash, its parent reports that, and the main thread answers what is still open
with `ERR_WORKER_MESSAGING_FAILED`. Bun leaves the sender waiting when the worker exits or is terminated before it took
the message.

Two more senders succeed here that Bun refuses: a message reaches a web `Worker`, and a listener that a `--require`
module installed.

`tests/fixtures/worker-post-to-thread` and `worker-post-to-thread-entries` run the same on Linux;
`worker-post-to-thread-ends` has a wanted output of its own.

## Classification

| Patch or source | Class | Change |
| --- | --- | --- |
| [`crates/bunwasm-runtime/src/js/worker_messaging.ts`](#postmessagetothread) | Port | Bun's protocol over the runtime's routes between threads. |

[Ledger scope and pinned revisions](scope.md).

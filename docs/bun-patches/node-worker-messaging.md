## postMessageToThread

Upstream: Bun `src/js/internal/worker/messaging.ts`, revision `a7733435cf40429e3b35c36072769df2052b80f1`.

`worker_messaging.ts` is `worker_threads.postMessageToThread`, with Bun's checks, timeout and errors. Bun gives each
thread a port to the main thread. Here the message goes over the route that the main thread already keeps to every
worker, and the result returns on it.

`tests/fixtures/worker-post-to-thread` runs the same on Linux.

## Classification

| Patch or source | Class | Change |
| --- | --- | --- |
| [`crates/bunwasm-runtime/src/js/worker_messaging.ts`](#postmessagetothread) | Port | Bun's protocol over the runtime's routes between threads. |

[Ledger scope and pinned revisions](scope.md).

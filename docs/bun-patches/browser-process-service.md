## Browser process service

Class **Host feature**, original adapters. The kernel owns processes in the page, so Bun has no process
service of its own. This record covers what is left on Bun's side of it.

- **Signals:** `js/process.ts` and `js/process_signals.ts` tell the process crate at once when the first
  handler of a signal is added or the last one removed. A signal without a handler has its default
  action. SIGPIPE starts ignored, as in Node 26.7.0 and Bun 1.4.2. A listener for it gets it, and removing
  the last one restores the default. An EPIPE that nobody catches is an ordinary uncaught error with
  status 1.
- **How a child ended** comes from `waitpid`, never from a status such as 143 or from an earlier
  `kill`.
- **`readStdin`** flushes stdout before it waits, so a parent that waits for a prompt can't block it.
- **The browser's engine:** `web/src/program-adapter.ts` is what the kernel loads beside the program, and
  `web/src/engine-host.js` runs scripts on the Worker's engine.

`tests/browser` runs all of it in a page. `crates/bunwasm-process/src/tests.rs` runs natively and on the
kernel.

## Classification

| Patch or source | Class | Change |
| --- | --- | --- |
| [Browser process service](#browser-process-service) | Host feature | Original signal handlers over `signalfd`, and the adapter that the kernel loads for the browser's engine |

[Ledger scope and pinned revisions](scope.md).

## The less used members of process

Upstream: Bun `src/jsc/bindings/BunProcess.cpp`, revision `a7733435cf40429e3b35c36072769df2052b80f1`.

`process_extras.ts` has `process.assert`, `ref`, `unref` and `debugPort` with Bun's checks and messages, and the
object whose keys are the named exports of `node:process`. `process.ts` loads it when one of them is first used.

`threadCpuUsage` throws `ERR_NOT_SUPPORTED_IN_WASM`. The clocks of CPU time that WASI's `clock_time_get` answers this program count
the time that it sleeps or waits as well, and a profiler would take that for work.

`tests/fixtures/process-exports` runs the same on Linux.

## Classification

| Patch or source | Class | Change |
| --- | --- | --- |
| [`crates/bunwasm-runtime/src/js/process_extras.ts`](#the-less-used-members-of-process) | Port | Bun's functions in TypeScript. |

[Ledger scope and pinned revisions](scope.md).

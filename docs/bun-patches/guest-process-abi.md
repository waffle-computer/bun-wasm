## Guest process ABI

Class **Host feature**, original adapters. `crates/bunwasm-process` starts, waits for and signals
children through the C library, for the runtime (`process_natives.rs`, `js/spawn.ts`) and for the package
manager (`crates/bunwasm-pm/src/wasi_spawn.rs`). [What Bun needs from the system](../host-abi.md#processes)
describes the calls. The option names and result shapes of `Bun.spawn` and `node:child_process` are the
behavior being kept. No Bun or Node source is copied.

What `spawn.ts` decides itself:

- **Input:** stdin is converted and checked before a pipe or a child exists. A sink keeps the rest of
  a partial write until the pipe takes it, so Node's write and final callbacks can't report success
  early. A child that closes its stdin early makes the rest of the input disappear for
  `spawnSync`, and is an error of the write otherwise.
- **Output:** pipes are read only when somebody asks, and are read before the end of the child is
  reported, so what it wrote comes ahead of `exited` and Node's `exit`. `maxBuffer` counts only for
  helpers that collect everything.
- **Loop reference:** a caller's `ref()` and `unref()` are kept apart from what the pipes need.
- **Worker threads:** a `Worker` is a child process with two more pipes (`worker_channel.ts`,
  `worker_threads.ts`). The parent kills the ones that are left when it ends, after its `exit`
  listeners ran. Ordinary children outlive their parent.

`Bun.sleepSync` waits for signals too, and their handlers run at the next turn of the event loop.

## Classification

| Patch or source | Class | Change |
| --- | --- | --- |
| [Guest process ABI](#guest-process-abi) | Host feature | Original process crate over the C library, spawn facade and worker threads over pipes |

[Ledger scope and pinned revisions](scope.md).

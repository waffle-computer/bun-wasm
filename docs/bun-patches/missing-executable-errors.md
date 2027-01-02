## Missing executable errors

Class **Host feature**, original adapter in `crates/bunwasm-runtime/src/js/spawn.ts`.

`posix_spawnp` reports ENOENT, EACCES, ENOTDIR, ENOEXEC, ENOMEM, EAGAIN and the like. A working
directory that is missing or no directory is ENOENT or ENOTDIR.

- `Bun.spawn` and `Bun.spawnSync` throw, after they closed the pipes they made.
- `child_process.spawn` emits `error`, then `close`, and neither `spawn` nor `exit`. The error has
  `code`, `errno`, `syscall`, `path` and `spawnargs`, and requested pipes still exist as streams.
- `child_process.spawnSync` answers a null status and no output array.

A child that exits with 126 or 127 is an ordinary exit.

Behavior references at Bun revision `5e0baa66516f3af00b008cdf1521c681317741e8`:
`src/runtime/api/bun/js_bun_spawn_bindings.rs::throw_command_not_found`,
`src/js/node/child_process.ts`, `test/js/node/test/parallel/test-child-process-spawn-error.js`,
`test/js/node/test/parallel/test-child-process-spawnsync.js` and the close-event tests in
`test/js/node/child_process/child_process.test.ts`.

## Classification

| Patch or source | Class | Change |
| --- | --- | --- |
| [Missing executable errors](#missing-executable-errors) | Host feature | Original translation of start errors into those of Bun and Node |

[Ledger scope and pinned revisions](scope.md).

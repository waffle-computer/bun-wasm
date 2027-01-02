## Process startup and executable identity

Class **Host feature**, original adapters.

A program that can't start is an error of `posix_spawnp`, so there is no state between start and
running. `Bun.spawn` and `spawnSync` throw it, and Node's `ChildProcess` emits `error` and then
`close` ([missing executables](missing-executable-errors.md)). Node's `spawn` event comes in a later turn,
before `exit`.

`process.execPath` is what `/proc/self/exe` links to, whatever name or PATH the program was
started with. `process.argv0` is that name. Worker threads, `fork` and package scripts start
`process.execPath`, so an environment without Bun in PATH doesn't stop them.

## Classification

| Patch or source | Class | Change |
| --- | --- | --- |
| [Process startup and executable identity](#process-startup-and-executable-identity) | Host feature | Original start errors and `process.execPath` from `/proc/self/exe` |

[Ledger scope and pinned revisions](scope.md).

## 0045 Security scanner pipes

File `0045-wasm-exchange-security-scanner-requests-over-inherit.patch`. Class **Port**.
Upstream `src/install/PackageManager/security_scanner.rs` at Bun revision
`a7733435cf40429e3b35c36072769df2052b80f1`.

Bun's `scanner-entry.ts` reads the package list to EOF on descriptor 4 before it writes
the result on descriptor 3. On WASI, the installer passes two pipe ends through
`bun_spawn` and uses blocking I/O in that order. It closes the request, reads the
response and waits for the child even if a write failed. Bun checks the exit status
and the scanner's JSON and decides whether to continue.

The original adapter in `crates/bunwasm-pm/src/wasi_spawn.rs` passes inherited extra
descriptors to Waffle. It rejects requests for a buffered extra descriptor, which
would need a socket pair. The runtime parses the scanner's `-e` entry as TSX.

`tests/fixtures/install-scanner` runs both a local file and a package. It checks the
packages the scanner saw and whether installation wrote the dependency to disk.

## Classification

| Patch or source | Class | Change |
| --- | --- | --- |
| [0045](#0045-security-scanner-pipes) | Port | Pass scanner requests and responses through Waffle pipes. |

[Parent context](bun-patch-series.md).

[Ledger scope and pinned revisions](scope.md).

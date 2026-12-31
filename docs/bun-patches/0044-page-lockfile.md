## 0044 A lockfile of the page's own

File `0044-wasm-install-WebAssembly-builds-from-a-lockfile-of-t.patch`. Class **WASI port**. Upstream
`src/install` and `src/install_types/resolver_hooks.rs` at Bun revision `a7733435cf40429e3b35c36072769df2052b80f1`.
It replaces what [0032](0032-wasi-lockfile-reconcile-and-npm-bun-tag.md) and
[0033](0033-wasi-security-integrity-frozen-and-tag-substitutions.md) did to lockfiles.

`bun.lock` is read and written as Bun on Linux does. What a page needs instead of native packages goes into a copy of the
lockfile in memory, from which the packages are installed. [Installing npm packages](../install.md#one-lockfile-for-all-computers)
has the behavior.

### Local changes

- `PackageManager/page_lockfile.rs` (new, a child of `install_with_manager.rs`): builds the copy with upstream's own
  `clean_lockfile`, `enqueue_row` and `resolve_pending_tasks`. Each WebAssembly build is resolved through a row that no
  package owns, and then the rows of the native package are pointed at it. `clean` drops rows without an owner and what
  only they need. The copy is written to `node_modules/.bun-wasm.lock` with upstream's text writer, below a line with the
  number of the rules and a hash of `bun.lock`'s packages and edges.
- `PackageManager/install_with_manager.rs`: takes the copy before the packages are placed, exchanges it for the lockfile
  to compare and save, and takes it again to remove what is no longer needed. `yarn.lock` is written while the lockfile
  itself is in place. The answer to a security scan is a function of its own, because the packages that `bun.lock`
  doesn't name are scanned too.
- `PackageManager/PackageManagerEnqueue.rs`: a package that is exchanged gets no download, like one for another platform,
  and the manifest of its WebAssembly build is requested early.
- `PackageManager/security_scanner.rs`: `perform_security_scan_of`, for given packages.
- `PackageManager/PackageManagerOptions.rs`: the flag for an explicit `--frozen-lockfile` is gone. Without a lockfile
  such an install succeeds, as on Linux.
- `prune.rs`: `bun prune` goes by the kept copy if it belongs to the present lockfile. The link of a dropped dependency is
  found under the name of its WebAssembly build.
- `lockfile/bun.lock.rs`, `lockfile/bun.lockb.rs`, `resolver_hooks.rs`: Bun knows no `cpu` value `wasm32` and records
  `none`. It is written that way, and read as `wasm32` if the name of the package has `wasm32` in it. The bits of a
  `bun.lockb` are converted both ways.
- `npm.rs`: the generation of the manifest cache is `wasi3` ([0038](0038-wasi-manifest-cache-generation.md)).
- `wasi_platform.rs`: `PackageChange` is what the tables in `crates/bunwasm-pm/src/platform_manifest.rs` say about one
  package. The overrides per row and the reconciliation are gone.

### Why

A lockfile that a page rewrote had no native packages, so the project no longer installed for others. One from Linux was
refused with `--frozen-lockfile`, and otherwise lost its `wasm32` packages.

## Classification

| Patch or source | Class | Change |
| --- | --- | --- |
| [0044](#0044-a-lockfile-of-the-pages-own) | WASI port | Install WebAssembly builds from a copy of the lockfile, and keep the lockfile as on Linux. |

[Ledger scope and pinned revisions](scope.md).

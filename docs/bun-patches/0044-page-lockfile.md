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
  `clean_lockfile`, `enqueue_row` and `resolve_pending_tasks`. Each WebAssembly build is asked for by a row that no
  package owns, and then the rows of the native package are pointed at it. The row is an `npm:` alias, to which upstream
  applies no aliases, catalogs or plain overrides, and workspaces aren't linked meanwhile. What it leads to is used only if
  it is exactly that package. `clean` drops rows without an owner and what only they need. Builds that the install can do
  without are resolved one after the other, so that an error about one leaves out only that one. Every install and
  `bun prune` make the copy in this way.
- `PackageManager/page_needs.rs` (new): which packages are placed, with `lockfile/reachable.rs`, and the answers of the
  registry about `cpu`, with `populate_manifest_cache`.
- `PackageManager/page_record.rs` (new): `node_modules/.bun-wasm.lock`. It holds the pins: the packages that `bun.lock`
  doesn't name, each with its digest. They are carried into the next copy with upstream's `Cloner`. It also holds the
  registry's answers about `cpu`. The first line has the format's number and the SHA-512 of all that follows. Then come
  lines with the added packages and the answers, and then the last copy in upstream's text format, from which the entries
  are read. It is written to a new file and renamed.
- `PackageManager/install_with_manager.rs`: takes the copy before the packages are placed, exchanges it for the lockfile
  to compare and save, and takes it again to remove what is no longer needed. `yarn.lock` is written from the lockfile
  itself. The answer to a security scan is a function of its own, because the packages that `bun.lock` doesn't name are
  scanned too.
- `lockfile/reachable.rs`: the workspaces that are linked are a function of their own, to use it here too.
- `PackageManager/PackageManagerEnqueue.rs`: a package that is exchanged gets no download, like one for another platform,
  and the manifest of its WebAssembly build is requested early.
- `PackageManager/security_scanner.rs`: `perform_security_scan_of`, for given packages.
- `PackageManagerOptions.rs`: the flag for an explicit `--frozen-lockfile` is gone. Without a lockfile
  such an install succeeds, as on Linux.
- `prune.rs`: `bun prune` goes by the copy. The link of a dropped dependency is
  found under the name of its WebAssembly build.
- `lockfile/bun.lock.rs`, `lockfile/bun.lockb.rs`, `resolver_hooks.rs`: Bun knows no `cpu` value `wasm32`, and neither
  does its table of names here. `Architecture` has a bit for a page beside the others, which is taken out when a lockfile
  is written. `npm.rs` sets it from the list in a manifest. Builds for other systems than WASI read and write what they
  did.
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

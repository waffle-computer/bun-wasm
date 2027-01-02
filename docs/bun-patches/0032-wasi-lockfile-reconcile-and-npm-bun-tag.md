## Patch 0032: Reconcile existing lockfiles for Wasm platform packages and verify `.bun-tag` on npm installs

Class **WASI port** and **Upstream bug fix**. Applies to `vendor/bun` on branch `wasm` on top of Bun revision `a7733435cf40429e3b35c36072769df2052b80f1`, exported as `patches/bun/0032-wasm-reconcile-lockfile-platform-substitutions-and-c.patch`.

### Local changes

- `vendor/bun/src/install/PackageInstall.rs`: adds `has_bun_tag` and requires `.bun-tag` to be absent when verifying an `Npm` resolution against an existing `node_modules/<pkg>` directory.
- `vendor/bun/src/install/wasi_platform.rs`, `install_with_manager.rs`: the patch file also adds a reconciliation that rewrote a native `bun.lock` for the page. [0044](0044-page-lockfile.md) removes it: a lockfile stays as Bun on Linux writes it.

### Why

- Direct tarball and git installs write `.bun-tag` into `node_modules/<pkg>`, whereas npm registry installs never do. When a dependency switched from a direct tarball to an npm registry package at the same `name` and `version`, `PackageInstall::verify` previously checked only `package.json` `name`/`version` and left the direct-tarball files on disk.

## Classification

| Patch or source | Class | Change |
| --- | --- | --- |
| `patches/bun/0032-wasm-reconcile-lockfile-platform-substitutions-and-c.patch` (`wasi_platform.rs`, `install_with_manager.rs`) | WASI port | Superseded by [0044](0044-page-lockfile.md). |
| `patches/bun/0032-wasm-reconcile-lockfile-platform-substitutions-and-c.patch` (`PackageInstall.rs`) | Upstream bug fix | Reject stale `.bun-tag` directories when verifying an `Npm` resolution of the same version. |

[Ledger scope and pinned revisions](scope.md).

## Upstream package-manager guest (`crates/bunwasm-pm`)

Class **Host feature**. Original WASI adapters in `crates/bunwasm-pm/` and
`crates/bunwasm-runtime/src/bunx.rs`, plus thin CLI wiring in `crates/bunwasm-pm/src/cli.rs`
that includes upstream Bun's CLI command modules from `vendor/bun/src/runtime/cli/` at
Bun revision `a7733435cf40429e3b35c36072769df2052b80f1` via `#[path]`.

`dist/bun-pm.wasm` (`scripts/build-bun-pm.sh`) is a program of its own at `/usr/lib/bun/bun-pm`. `bun` becomes it
with `exec` for `bun install` and the like, so a page loads it only then.

### Original adapters

- `crates/bunwasm-pm/src/main.rs`: entry point, dispatch of subcommands and the event loop.
- `crates/bunwasm-pm/src/wasi_http.rs`: implements `bun_http`'s hooks over `crates/bunwasm-net`, with a
  limit of requests at a time, redirects, credentials of `.npmrc` and an end for all others when one
  fails.
- `crates/bunwasm-pm/src/wasi_archive.rs`: implements `bun_libarchive`'s WASI extraction
  hook using pure-Rust `flate2` + `tar` while calling upstream `bun_libarchive`'s own path
  normalization, permission calculation, and deferred-symlink validation helpers.
- `crates/bunwasm-pm/src/wasi_spawn.rs`: implements `bun_spawn`'s and `PosixBufferedReader`'s hooks over
  `crates/bunwasm-process`.
- `crates/bunwasm-pm/src/platform_manifest.rs`: the tables of official WebAssembly builds (esbuild, Lightning CSS,
  Rollup, Next 15/16 SWC, Rolldown, Oxc) and of temporary pins, which [0044](0044-page-lockfile.md) asks for, and
  the pruning and credential check of registry metadata.
- `crates/bunwasm-pm/src/wasi_glue.rs`: minimal symbol shims required to link `bun_install`
  without JavaScriptCore or a native runtime.
- `crates/bunwasm-runtime/src/bunx.rs`: `bun x` installs into its cache with `process.execPath install`,
  under a lock on a file (`bunx_lease.rs`). It passes the project's `bunfig.toml` as `--config=<path>` and its
  `.npmrc` by path in `BUN_WASM_PROJECT_NPMRC`, so no credentials are copied.
- `crates/bunwasm-transpiler/src/lib.rs`: exposes upstream `bun_ini` `.npmrc` cache-dir and
  resolved-AST fingerprinting plus `is_dependency_dist_tag` (matching `vendor/bun/src/install/dependency.rs`'s
  `Tag::infer` via upstream `bun_semver::Version::parse_utf8`) to `bunx.rs` without linking
  `bun_install` into core guests.
- `src/install-bun.ts`: registers the program with the kernel.

### Upstream CLI modules included via `#[path]`

`crates/bunwasm-pm/src/cli.rs` includes upstream Bun's unmodified CLI driver modules
(`dedupe_command.rs`, `install_command.rs`, `link_command.rs`, `outdated_command.rs`,
`package_manager_command.rs`, `patch_command.rs`, `patch_commit_command.rs`,
`pm_cache_prune_command.rs`, `pm_fetch_command.rs`, `pm_licenses_command.rs`,
`pm_pkg_command.rs`, `pm_trusted_command.rs`, `pm_version_command.rs`,
`pm_view_command.rs`, `prune_command.rs`, `unlink_command.rs`, `why_command.rs`)
without copying or modifying their source, and provides explicit unsupported-command
stubs for `pack_command`, `pm_diff_command`, and `scan_command`.

## Classification

| Patch or source | Class | Change |
| --- | --- | --- |
| `crates/bunwasm-pm/src/{main,wasi_http,wasi_archive,wasi_spawn,platform_manifest,wasi_glue}.rs` | Host feature | Original adapters between upstream `bun_install` and the C library, and pure-Rust tar and gzip. |
| `crates/bunwasm-pm/src/cli.rs` | Host feature | Thin `#[path]` wiring that compiles upstream `vendor/bun/src/runtime/cli/` package-manager commands into `dist/bun-pm.wasm`. |
| `crates/bunwasm-runtime/src/bunx.rs` | Host feature | Installs with a child `bun install`. |

[Ledger scope and pinned revisions](scope.md).

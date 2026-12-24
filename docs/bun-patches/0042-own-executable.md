## 0042 Find Bun's own executable on WASI

File `0042-wasm-find-Bun-s-own-executable-on-wasi.patch`. Class **Port**. Upstream
`src/bun_core/util.rs` at Bun revision `a7733435cf40429e3b35c36072769df2052b80f1`.

`self_exe_path` gives scripts their `npm_execpath`, and the security scanner and the `node` links for
scripts start what it names. Rust's standard library has no `current_exe` for WASI, so the function
always failed there. The patch reads an absolute `argv[0]` and otherwise the link `/proc/self/exe`.
The package manager and the lint tools are programs of their own; `bun` starts them with its own
path as `argv[0]`, so they name Bun and not themselves.

## Classification

| Patch or source | Class | Change |
| --- | --- | --- |
| [0042](#0042-find-buns-own-executable-on-wasi) | Port | `self_exe_path` on WASI. |

[Parent context](bun-patch-series.md).

[Ledger scope and pinned revisions](scope.md).

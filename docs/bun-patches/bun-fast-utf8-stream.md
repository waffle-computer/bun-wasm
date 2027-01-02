## Bun fast-utf8-stream builtin (`fs.Utf8Stream`)

Class **Port** (generated builtin) + **Host feature** (loader glue and validators).

Upstream Bun source revision `a7733435cf40429e3b35c36072769df2052b80f1`, file `src/js/internal/streams/fast-utf8-stream.ts` (ported by Bun from Node.js `lib/internal/streams/fast-utf8-stream.js`, derived from SonicBoom). bun-wasm includes `internal:streams/fast-utf8-stream` in `scripts/bun-builtins.json` and exposes it lazily as `fs.Utf8Stream` from `crates/bunwasm-runtime/src/js/node_fs.js`. The generated module (`crates/bunwasm-runtime/generated/builtins/89.js`) is produced unchanged by `scripts/generate-bun-builtins.sh` (see [bun-generated-builtins.md](bun-generated-builtins.md)).

`fast-utf8-stream.ts` requires `internal/validators` and throws four of Bun's `$ERR_*` errors. Both are Bun's own: the
validators are its module over the native ones of `bun_native_hooks.ts`, and the errors come from the generated table
(see [bun-native-hooks.md](bun-native-hooks.md)).

## Classification

| Patch or source | Class | Change |
| --- | --- | --- |
| [`crates/bunwasm-runtime/generated/builtins/89.js`](#bun-fast-utf8-stream-builtin-fsutf8stream) | Port | Bun's generated `internal:streams/fast-utf8-stream` module, unchanged. |
| [`scripts/bun-builtins.json`, `crates/bunwasm-runtime/src/js/bun_builtins.ts`, `crates/bunwasm-runtime/src/js/node_fs.js`](#bun-fast-utf8-stream-builtin-fsutf8stream) | Host feature | Manifest selection, loader dispatch, and lazy `fs.Utf8Stream` getter. |

[Ledger scope and pinned revisions](scope.md).

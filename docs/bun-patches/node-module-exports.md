## node:module and its SourceMap

Upstream: Bun `src/jsc/modules/NodeModuleModule.cpp`, `src/sourcemap_jsc/JSSourceMap.rs` and `src/sourcemap/Mapping.rs`, revision `a7733435cf40429e3b35c36072769df2052b80f1`.

`node_module.ts` holds `node:module`, which was part of `builtins.js`, with the names that Bun has beside it: `register`,
`findSourceMap`, `syncBuiltinESMExports`, `runMain`, `_findPath`, `_stat`, `_initPaths` and others.
`source_map.ts` is `module.SourceMap` with Bun's reader of mappings and its messages.

Local change: `module._load` loads the module, where Bun's returns nothing.

## Classification

| Patch or source | Class | Change |
| --- | --- | --- |
| [`crates/bunwasm-runtime/src/js/node_module.ts`](#nodemodule-and-its-sourcemap) | Port | Bun's names of the module on the runtime's loader. |
| [`crates/bunwasm-runtime/src/js/source_map.ts`](#nodemodule-and-its-sourcemap) | Port | Bun's SourceMap in TypeScript. |

[Ledger scope and pinned revisions](scope.md).

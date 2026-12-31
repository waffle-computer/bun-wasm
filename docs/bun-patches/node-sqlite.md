## node:sqlite

Upstream: Bun `src/jsc/bindings/NodeSqlite.cpp` and `src/js/node/sqlite.ts`, revision `a7733435cf40429e3b35c36072769df2052b80f1`.

`node_sqlite.ts` has `DatabaseSync`, `StatementSync`, `SQLTagStore`, `backup` and `constants` over the SQLite that `bun:sqlite`
already uses. The checks, the messages and the order of both follow the C++ file. `sqlite/node.rs` adds what only
this module needs: limits and settings of a connection, a row at a time as an array, the origin of columns, whole
images and the online backup.

Not here, and each throws with its reason: `function`, `aggregate` and `setAuthorizer`, for which SQLite has to call the
program from within a query, and sessions, which the SQLite of this build is compiled without.

## Classification

| Patch or source | Class | Change |
| --- | --- | --- |
| [`crates/bunwasm-runtime/src/js/node_sqlite.ts`](#nodesqlite) | Port | Bun's module in TypeScript over the runtime's SQLite natives. |
| [`crates/bunwasm-runtime/src/sqlite/node.rs`](#nodesqlite) | Host feature | The natives that only node:sqlite uses. |

[Ledger scope and pinned revisions](scope.md).

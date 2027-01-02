### Bun SQLite

`crates/bunwasm-runtime/src/js/bun_sqlite.ts`. Class **Port**. Upstream `src/js/bun/sqlite.ts` and the behavior implemented by `src/jsc/bindings/sqlite/JSSQLStatement.cpp` at the Bun pin.

Adapt Database/Statement behavior, constants, named-parameter handling, strict mode, query caching, and transaction wrappers. Replace `$cpp` calls and JSC statement objects with numeric handles and `native.sqlite` operations implemented in Rust in `crates/bunwasm-runtime/src/sqlite.rs`. JavaScript shapes values and rows while Rust binds and steps the unmodified SQLite library. This keeps SQLite usable without Bun's C++ engine bindings. The Rust ABI adapter is original code, not a copy of `JSSQLStatement.cpp`.

A connection uses SQLite's `unix` file system with `fcntl` locks, so programs that share a database take turns as they do natively. We compile SQLite without its write-ahead log because `bunwasm-posix` rejects the writable shared file mapping that SQLite uses for the log index.

The transaction controller and wrapper retain code Bun explicitly attributes to Joshua Wise's better-sqlite3 `lib/methods/transaction.js`. The retained upstream revision is Bun's pin. A separate better-sqlite3 import revision is not recorded in that section. Keep BEGIN/COMMIT, nested savepoints, rollback, and the four transaction modes, replacing statement ownership/preparation with the local native-handle model. This is inherited copied implementation, not an original transaction adapter.

The TypeScript conversion preserves the ported executable syntax, strict directive, transaction wrappers, statement identity, and value conversion. No upstream dependency source was changed or re-imported.

Iterator closure resets the live native statement in a `finally` block, including early break, explicit return, and loop-body exceptions. This original Rust reset adapter preserves bindings and execution metadata without finalizing the statement. Finalized, released, and force-closed statements are cleanup no-ops. The adapter ignores SQLite reset's previous-step status so cleanup does not replace the original error.

`values()` and `raw()` return an empty array for a statement without columns, such as an `INSERT`, as `all()` does and as Bun does.

## Which values a call binds

`holdsNamedParameters`, `namedValue` and `missing` adapt `SQLiteBinder` and `SQLiteBindingsMap` in `JSSQLStatement.cpp`, checked against Bun 1.4.4:

- A named parameter is read by its exact name (`$a`), then by its bare name (`a`). Strict mode reads the bare name first. `?` and `?NNN` go by position, counted from 0.
- An array is a list of values. An object holds named parameters, except when it is a value of its own, such as a `Date`, a `Map` or an `ArrayBuffer`. Bun decides that by the engine's cell type. The port has no cell types, so it takes objects with `Object.prototype` or no prototype directly and compares the `Object.prototype.toString` tag of the others with a fixed list.
- `ArrayBuffer` and `SharedArrayBuffer` bind as blobs. A `Date` throws a `TypeError`, wherever it is passed.
- A missing parameter in strict mode is reported without its prefix, or as `?2` when it has no name. A statement that also has numbered parameters reports names as the SQL spells them.
- Values are read once, in parameter order. Bytes are copied before the next getter can run. A detached buffer binds as an empty blob.
- A call that fails leaves nothing of an earlier call bound, only the values before the failure. An out-of-range BigInt in safe-integer mode clears those too. Bun binds while it reads; the port reads first and then binds what it has.
- A statement without parameters ignores its arguments. `db.prepare()` takes a single plain value and drops it when the statement needs another number of values. `db.run()` reports a wrong number in both cases.
- `iterate()` stops with Bun's error when its statement was run again, also by a call that failed. The statement counts what takes its cursor, and the iterator compares that number. It is raised only right before a native call that resets the statement, because a replaced iterator no longer resets it itself, and the reset is what commits an `INSERT … RETURNING`. `columnTypes` refuses a writing statement before that, so a running iterator goes on.

Because the port binds after reading, a getter that runs or finalizes the statement being bound differs: a value read before an inner call is still bound afterwards, and when a getter finalizes the statement and then throws, the finalized-statement error is reported.

A class instance whose own `Symbol.toStringTag` is one of the listed names is refused here, while Bun reads named parameters from it.

`tests/fixtures/sqlite-params` compares these cases with native Bun.

## Classification

| Patch or source | Class | Change |
| --- | --- | --- |
| [`crates/bunwasm-runtime/src/js/bun_sqlite.ts`](#bun-sqlite) | Port | Move Bun's SQLite wrapper and inherited transaction code onto Rust SQLite natives. |

[Parent context](bun-patch-series.md).

[Ledger scope and pinned revisions](scope.md).

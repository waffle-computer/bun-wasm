## Module globals of eval code

Upstream: Bun `src/jsc/bindings/ExposeNodeModuleGlobals.cpp`, revision `a7733435cf40429e3b35c36072769df2052b80f1`.

`bun -e`, `bun -p`, `bun -` and `bun repl` give their code the built-in modules as globals: `fs`, `path`, `sqlite` and 38 more.
The code of a worker, `eval: true` or a data URL, doesn't get them, as in Bun.
`node_globals.ts` has the same list and loads a module when the code first names it. Bun's globals are native accessors that look like
values; here a descriptor shows a getter until the first use. `tests/fixtures/eval-module-globals` compares them with Bun on Linux.

## Classification

| Patch or source | Class | Change |
| --- | --- | --- |
| [`crates/bunwasm-runtime/src/js/node_globals.ts`](#module-globals-of-eval-code) | Host feature | The list of Bun's file, with lazy getters. |

[Ledger scope and pinned revisions](scope.md).

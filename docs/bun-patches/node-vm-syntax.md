## Syntax check of vm.Script

Upstream: Bun `src/jsc/bindings/NodeVMScript.cpp`, revision `a7733435cf40429e3b35c36072769df2052b80f1`.

Bun parses a script when `new vm.Script()` is called, and a program learns of a syntax error there. A browser has no parse without a run,
so `node_vm.ts` gives the engine the script behind a `throw`: the whole text is parsed before that first statement, and nothing of it runs.
It is evaluated inside an arrow function, which keeps its declarations away from the globals and has no `return` or `new.target`.
The message is the browser engine's own. `repl.isValidSyntax` of `node_repl.ts` uses the same check.

`tests/fixtures/node-vm-syntax` compares which code is refused with Bun on Linux.

## Classification

| Patch or source | Class | Change |
| --- | --- | --- |
| [`crates/bunwasm-runtime/src/js/node_vm.ts`](#syntax-check-of-vmscript) | Host feature | A script is parsed when it is made. |

[Ledger scope and pinned revisions](scope.md).

## Syntax check of vm.Script

Upstream: Bun `src/jsc/bindings/NodeVMScript.cpp`, revision `a7733435cf40429e3b35c36072769df2052b80f1`.

Bun parses a script when `new vm.Script()` is called, and a program learns of a syntax error there. A browser has no parse without a run,
so `node_vm.ts` gives the engine the script behind `throw 0;`: the whole text is parsed before that first statement, and nothing of it runs.
It is evaluated inside an arrow function, which keeps its declarations away from the globals and has no `return` or `new.target`.
No name of the runtime is in the text, so a script may declare any.

The `throw` ends the directives of a script. A text with `use strict` in it is therefore parsed a second time, as it is, as the body of a
function that nobody calls: there its own directives count, wherever comments or other directives stand around them. Code that parses
as strict code parses without the directive too, so the two answers never contradict each other.
The message is the browser engine's own. `repl.isValidSyntax` of `node_repl.ts` uses the same check.

The script's `cachedData`, `cachedDataProduced`, `cachedDataRejected` and `sourceMapURL` are getters of the class, as in Bun.

`tests/fixtures/node-vm-syntax` compares which code is refused with Bun on Linux.

## Classification

| Patch or source | Class | Change |
| --- | --- | --- |
| [`crates/bunwasm-runtime/src/js/node_vm.ts`](#syntax-check-of-vmscript) | Host feature | A script is parsed when it is made. |

[Ledger scope and pinned revisions](scope.md).

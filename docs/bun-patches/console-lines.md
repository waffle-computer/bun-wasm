# Lines of standard input from console

| Source | Class | Change |
| --- | --- | --- |
| `crates/bunwasm-runtime/src/js/console_lines.ts` | Port | The async iterator of Bun's `src/js/builtins/ConsoleObject.ts`, over `Bun.stdin.stream()`. |

Upstream revision: Bun `a7733435cf40429e3b35c36072769df2052b80f1`.

`for await (const line of console)` was missing. The lines are those of Bun, also the empty one after the last line
feed. `console` loads the module at the first loop. A line that comes in many pieces is joined once, and each piece is
searched once, so a line of many megabytes takes a time in proportion to its length.

One difference is on purpose. When a loop ends early, Bun loses the part of a line that it has already read: the next
loop begins in the middle of that line. Here the next loop gets the whole line.

The fixtures `console-lines` and `console-long-line` print the same with Bun 1.4.5, and the terminal session `dialogs` compares the screen.

[Ledger scope and pinned revisions](scope.md).

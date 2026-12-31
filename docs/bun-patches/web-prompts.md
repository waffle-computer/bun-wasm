# alert(), confirm() and prompt()

| Source | Class | Change |
| --- | --- | --- |
| `crates/bunwasm-runtime/src/js/web_prompts.ts` | Port | Bun's `src/runtime/webcore/prompt.rs` in TypeScript over the runtime's `read` and `writeStdout`. |

Upstream revision: Bun `a7733435cf40429e3b35c36072769df2052b80f1`.

The three were missing. As in Bun they read standard input themselves and the whole program waits. `alert` and
`confirm` take one byte at a time and no more than their line. `prompt` reads up to 4096 bytes and keeps what it has
read ahead for the next `prompt`, so other readers don't see that part. A last line without its end is no answer:
`prompt` gives `null`. After Ctrl+D the next prompt asks again.

They use the engine's own text decoder and arrays. What a program does to `TextDecoder` or `Array.prototype` changes no
answer.

The globals load the module at their first use. Unlike in Bun they are not enumerable, as the other globals here.

The fixtures `web-prompts` and `prompt-own-methods` print the same with Bun 1.4.5, and the terminal session `dialogs` compares the screen.

[Ledger scope and pinned revisions](scope.md).

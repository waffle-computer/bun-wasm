## Text with escape sequences

Upstream: Bun `src/jsc/bindings/stringWidth.cpp`, `stringWidthTables.h`, `ANSIHelpers.h`, `sliceAnsi.cpp` and `wrapAnsi.cpp`, revision `a7733435cf40429e3b35c36072769df2052b80f1`.

`text_width.ts` says how many columns a text takes and which characters belong to a sequence. `slice_ansi.ts` and
`wrap_ansi.ts` are `Bun.sliceAnsi` and `Bun.wrapAnsi`. `scripts/generate-text-width.ts` makes `text_width_table.ts` from Bun's
table of grapheme classes, in runs of one class.

Local changes: they are TypeScript, so a call copies no text into the guest and back. The C++ code's paths for plain
ASCII became one test for it.

Verified with Bun's own `sliceAnsi.test.ts`, `sliceAnsi-fuzz.test.ts` and `wrapAnsi.npm.test.ts` and with 400,000 random
texts against Bun 1.4.5 on Linux, without a difference. `tests/fixtures/bun-ansi-text` keeps the cases.

## Classification

| Patch or source | Class | Change |
| --- | --- | --- |
| [`crates/bunwasm-runtime/src/js/text_width.ts`, `crates/bunwasm-runtime/src/js/slice_ansi.ts`, `crates/bunwasm-runtime/src/js/wrap_ansi.ts`](#text-with-escape-sequences) | Port | Bun's algorithms in TypeScript. |
| [`crates/bunwasm-runtime/src/js/text_width_table.ts`](#text-with-escape-sequences) | Port | Bun's Unicode table, generated. |

[Ledger scope and pinned revisions](scope.md).

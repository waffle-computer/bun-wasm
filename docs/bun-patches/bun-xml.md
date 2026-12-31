## Bun.XML

Upstream: Bun `src/runtime/api/XMLObject.rs` and `src/parsers/xml.rs`, revision `a7733435cf40429e3b35c36072769df2052b80f1`.

`Bun.XML.parse` runs Bun's own Rust parser, which the transpiler crate already contains; `crates/bunwasm-transpiler/src/data.rs`
names its two result shapes and says whether the input is text or bytes. `xml.ts` is `Bun.XML.stringify` and the checks of
the options in TypeScript.

Local change: a document nested deeper than 256 elements is refused before the parser starts, as for the other data
formats, because the guest's stack is smaller than a native one.

`tests/fixtures/bun-xml` runs the same on Linux.

## Classification

| Patch or source | Class | Change |
| --- | --- | --- |
| [`crates/bunwasm-runtime/src/js/xml.ts`](#bunxml) | Port | Bun's writer in TypeScript. |
| [`crates/bunwasm-transpiler/src/data.rs`](#bunxml) | Host feature | The formats that call Bun's parser. |

[Ledger scope and pinned revisions](scope.md).

## 0045 Top-level return in inline programs

File `0045-wasm-reject-top-level-return-in-an-inline-entry.patch`. Class **Port**.
Upstream `src/js_parser/visit/visit_stmt.rs` at Bun revision
`a7733435cf40429e3b35c36072769df2052b80f1`.

Bun rejects a top-level `return` in eval code. The browser executes the body
inside a generated function, where a JavaScript engine would accept that return.
During registration of inline code the visitor now reports the error at the
original statement. The parser already tracks whether a return is inside a
function. CommonJS files still get Bun's normal wrapper.

## Classification

| Patch or source | Class | Change |
| --- | --- | --- |
| [0045](#0045-top-level-return-in-inline-programs) | Port | Reject a return outside a function in inline code. |

[Parent context](bun-patch-series.md).

[Ledger scope and pinned revisions](scope.md).

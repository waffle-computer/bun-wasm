## 0043 `await using` in registration records

File `0043-wasm-lower-await-using-in-the-blocks-of-a-registrati.patch`. Class **Host feature**. Upstream
`src/js_parser/p.rs` and `src/js_parser/visit/visit_stmt.rs` at Bun revision
`a7733435cf40429e3b35c36072769df2052b80f1`.

A [registration record](module-registration-loader.md) runs a module's body as a generator, and only
async code can hold `await using`. Outside of functions there are two cases:

- **In a block, or in `for (await using x of y)`:** Bun's parser already knows how to replace `using`
  by a `try` and a call that disposes. The patch lets it do so for `await using` while it parses a
  record. Everywhere else it changes nothing. `should_lower_using_kind` holds the rule for both places.
- **At the top of the module:** Bun's own replacement moves exported classes out of the `try` and
  drops anonymous default exports, so it stays off here. The registration pass writes
  `const x = <loader>.u(value, 1)`, and the loader disposes when the body ends or throws, in the order
  of the language: last one first, with `SuppressedError` when more than one fails. If a module has one
  `await using`, its other top-level `using` declarations go the same way, so that one list has the
  order of all. A module without one keeps its `using` as written.

Tests: `register.rs` checks what the pass writes. `tests/fixtures/esm-loader/await-using` and
`await-using-errors` compare order, exports, errors and suspended modules with Node, and
`tests/fixtures/module-top-level-await-using` runs in the browser engine.

## Classification

| Patch or source | Class | Change |
| --- | --- | --- |
| [0043](#0043-await-using-in-registration-records) | Host feature | Lower `await using` outside of functions while parsing a registration record. |

[Parent context](bun-patch-series.md).

[Ledger scope and pinned revisions](scope.md).

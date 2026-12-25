# Keep the React Compiler in the tools guest

## Classification

| Patch or source | Class | Change |
| --- | --- | --- |
| `patches/bun/0027-wasm-gate-react_compiler-behind-a-cargo-feature-in-j.patch` (`vendor/bun/src/js_parser/`) | Port | Gate `bun_react_compiler` and its parser visit hooks behind an opt-in Cargo feature (`react-compiler`, off by default). |

## Upstream patch: `bun_js_parser` `react-compiler` feature

Upstream source: `oven-sh/bun` at pinned revision `a7733435cf40429e3b35c36072769df2052b80f1`:

- `src/js_parser/Cargo.toml`
- `src/js_parser/lib.rs`
- `src/js_parser/p.rs`
- `src/js_parser/parse/parse_entry.rs`
- `src/js_parser/parser.rs`
- `src/js_parser/visit/mod.rs`
- `src/js_parser/visit/visit_expr.rs`
- `src/js_parser/visit/visit_stmt.rs`

Local changes:
- Declare `default = []` and `react-compiler = ["dep:bun_react_compiler"]` in `src/js_parser/Cargo.toml` with `bun_react_compiler` marked `optional = true`.
- Guard `pub mod react_compiler_host`, the `P` react-compiler state fields, `JSXImportSymbols::tag_of`, and the parser/visitor hooks with `#[cfg(feature = "react-compiler")]`.

Reason:
- `bun-wasm` never enables the React Compiler in `bun`, `bun build`, or `Bun.Transpiler`: `crates/bunwasm-build/src/lib.rs` hardcodes `ReactCompilerMode::Disabled`, and `vendor/bun/src/js_parser/parser.rs` and `vendor/bun/src/bundler/options.rs` default it to `Disabled`. It is left intact there.

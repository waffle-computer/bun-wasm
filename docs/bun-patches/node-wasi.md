# WASI modules in JavaScript

Class **Host feature**. The builtin loader exposes Bun's `node:wasi` API to JavaScript. The browser supplies the WebAssembly instance. `tests/fixtures/wasi-memory-views` verifies refreshed memory views after growth and `tests/fixtures/shared-wasm-memory/instance-exports.ts` checks a reactor initialized through the [pinned instance proxy](wasi-instance-proxy-fixture.md).

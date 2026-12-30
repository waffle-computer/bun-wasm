# WebAssembly globals

Class **Host feature**. Original adapter. No upstream source is copied.

The browser owns global storage and conversions. `tests/fixtures/wasm-globals` exercises numeric constructors, imports, re-exports, traps and mutable aliases. `web/tests/webassembly-memory.test.ts` checks that shadowing a Global's value property does not change its imported value.

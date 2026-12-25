## Rollup WebAssembly distribution

Class **Host feature**. The original adapter in `crates/bunwasm-pm/src/platform_manifest.rs` selects the official `@rollup/wasm-node` distribution for Rollup 4 at the requested version. Version 4.64.7 includes `dist/native.js`, `dist/wasm-node/bindings_wasm.js` and `dist/wasm-node/bindings_wasm_bg.wasm`. They stay unchanged in the installed project.

The browser compiles and instantiates the package's WebAssembly. [Native memory lifetimes](native-wasm-lifetime.md) and [worker transfers](user-shared-objects.md) apply to those objects.

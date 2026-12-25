# Dormant Hermes source

Hermes was withdrawn from normal publication on November 1, 2026. Normal CI no longer builds its VM or
side, and no old binary can accompany newly published engines. Withdrawal is not
a test pass. Original artifacts and receipts remain historical evidence.

The VM, shim, adapters, patches, and native build recipes below remain for a
possible owner-authorized restart. Their old composition and host commands are
historical and do not run against the current supported-engine contracts. To
resume, first design and review one change restoring engine metadata, tags, input
and receipt scopes, native and web loaders, selectors, telemetry, staging, and
all corresponding gates. Then qualify a fresh exact source and native generation.
Do not edit old receipts or reinterpret a held release as permission to restart.

## Known engine limitation

The retained Hermes main revision `c36356f416ee19bb0d54c2e7ecb3c5fb0538a065`, with our WASI adapter, reports `Object.isSealed(proxy)` and `Object.isFrozen(proxy)` as false even when an empty-handler Proxy wraps a sealed or frozen object. The same result occurs without the module loader. Namespace descriptors, keys and mutation rules pass the focused check, but these introspection results do not. There is no workaround. This narrow known limitation is accepted for the Browser loader correction, not a Hermes qualification or permission to restart its parked engine work.

## Historical implementation and commands

The withdrawn implementation was a third paired engine program: the common core (`bun-hermes.wasm`, tagged `hermes`)
plus `hermes-engine.wasm`, a `wasm-ld --shared` side that compiles the shared engine driver with
`crates/bunwasm-engine-hermes/src/vm.rs` over the Hermes VM and its C shim (`crates/bunwasm-hermes`).
These are dormant sources, not a currently selectable engine.

Historical build and run commands, for restoration reference only:

```sh
source env.sh
export HERMES_BUILD_DIR=/work/tmp/bun-wasm-hermes-<lane>
hermes/build.sh                      # the VM library
scripts/build-bun-hermes.sh          # dist/bun-hermes.wasm + dist/hermes-engine.wasm
"$CARGO_TARGET_DIR/release/bun-wasm" --wasm dist/bun-hermes.wasm -- -e 'console.log(1 + 1)'
"$CARGO_TARGET_DIR/release/bun-wasm" --wasm dist/bun-hermes.wasm -- run tests/hermes/hello.cts
```

Settings: `BUN_WASM_HERMES_OPT` (`none` default, `user`, `all`) and
`BUN_WASM_HERMES_MAX_HEAP_MIB` (default 384). Heap exhaustion is fatal (exit 134).

Provenance: [engine program](bun-patches/hermes-engine-program.md).

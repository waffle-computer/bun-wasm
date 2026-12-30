# Guest memory telemetry

Class **Host feature**. Original adapter. No upstream source is copied.

`crates/bunwasm-cli/memory-telemetry.c` wraps the libc allocation entry points for the CLI. `crates/bunwasm-cli/build.rs` links the object and exports `bun_memory_telemetry`. The counters describe allocations in the Wasm guest. The Worker owns the JavaScript heap.

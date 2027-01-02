# Wasm memory maximum

Each Bun executable declares a 1 GiB maximum for its linear memory. The linkers read [max-memory.txt](../crates/bunwasm-cli/max-memory.txt) through [max_memory.rs](../crates/bunwasm-cli/max_memory.rs). The value must be a positive multiple of 65,536 bytes and no larger than 2 GiB. The adapter has paths that use signed 32-bit addresses.

A maximum does not guarantee an allocation will succeed. The browser also needs space for JavaScript objects, array buffers, the kernel and other Workers. Package compilers that instantiate WebAssembly in JavaScript have their own memories. [Memory views](memory-views.md) explains how the adapter handles growth.

`process.memoryUsage()` reports the JavaScript heap where the browser makes those figures available. Use `linearMemoryBytes()` in the internal test API to measure current guest capacity.

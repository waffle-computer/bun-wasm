# Wasm memory views

The browser engine reads results from the program's memory and writes arguments into it (`wasmCaller` in `web/src/engine-host.js`). It uses one `Uint8Array` and one `DataView` over all of the memory, from `memoryViews(memory)` in `web/src/memory-views.ts`.

The memory isn't shared. When it grows, the engine replaces its buffer and empties the views of the old one. `memoryViews` notices that and makes new ones, so callers ask again after each call into the program:

- Arguments: the view is taken after the guest's allocator has returned, because allocating can grow the memory.
- Results: strings and bytes are copied out before the program runs again.

The kernel has views of its own for what the program's C library asks. The two share nothing but the memory.

`web/tests/memory-views.test.ts` checks growth. The fixtures `memory-grow` and `wasi-memory-views` check it with calls into Bun before and after.

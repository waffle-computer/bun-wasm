# Single-agent WASI threading with shared memory

Classification: Port. Upstream `oven-sh/bun` at `a7733435cf40429e3b35c36072769df2052b80f1`,
paths `src/threading/Futex.rs` and `src/threading/ThreadPool.rs` after patch 0004.
The adaptation is reused from bun-wasm commit
`cc4f66eed1a0fb107e5c6aa4175248ab90cefa4f`, now exported as patch 0024.

A WASI process has one executing agent. The patch selects Bun's existing single-agent futex and inline task pool on WASI. Other targets retain their normal implementation. The browser handles atomic operations for JavaScript and its WebAssembly modules.

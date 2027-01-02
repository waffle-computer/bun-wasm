## 0041 Zero a signal set on WASI

File `0041-wasm-zero-a-signal-set-on-wasi-where-it-is-a-structu.patch`. Class
**Port**. Upstream `src/bun_core/lib.rs` at Bun revision
`a7733435cf40429e3b35c36072769df2052b80f1`.

`bun_core::ffi` implements `Zeroable` for `libc::sigset_t` on the platforms where the type is a
structure. Waffle's C library has real signals, and its `sigset_t` is musl's: an array of words
in a structure. The patch adds WASI to the platforms with the implementation. All bits zero is a
valid empty set there, as on Linux.

## Classification

| Patch or source | Class | Change |
| --- | --- | --- |
| [0041](#0041-zero-a-signal-set-on-wasi) | Port | `Zeroable` for `libc::sigset_t` on WASI. |

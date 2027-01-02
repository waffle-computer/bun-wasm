### libc

`third_party/libc` is libc **0.2.186**, selected by `[patch.crates-io]`. Class **Port**.

Only three source files differ from the published crate. `src/wasi/mod.rs` adds the unused POSIX fields to `rusage`, exposes the existing p2 socket definitions on p1, and exports `posix_compat`. New `src/wasi/posix_compat.rs` declares missing mmap, signal, process, spawn, terminal, resource, scheduling, and socket APIs and constants. Every constant and record matches Waffle's C library, whose numbers differ from Linux in places: `SIG_IGN` is `-2`, because small numbers are functions in WebAssembly, and `siginfo_t` has its fields at byte 16. `src/wasi/p2.rs` is corrected for the same reason: `sockaddr_storage` has 128 bytes, `MSG_PEEK` is 1, `SO_RCVTIMEO` is 20 and `SO_SNDTIMEO` is 21, and `sockaddr_un` is added. `bunwasm-posix` supplies missing symbols and implements `mmap` over the Rust allocator. It rejects shared writable file mappings even though Waffle supports them. Without this layer Bun's POSIX-oriented crates fail to compile or link for wasip1. The compatibility module reuses p2's existing `MSG_NOSIGNAL` rather than exporting a second ambiguous definition, and imports its types through the parent module without a redundant prelude import. These declarations describe Waffle's C library; they do not establish that upstream libc has the wrong WASI ABI.

The vendored package omits upstream tests and Cargo's `.cargo_vcs_info.json`. Other retained source and build files match the published 0.2.186 crate.


## Classification

| Patch or source | Class | Change |
| --- | --- | --- |
| [`third_party/libc/src/wasi/mod.rs`, `posix_compat.rs` and `p2.rs`](#libc) | Port | Declare missing WASI POSIX types and functions, with the numbers of Waffle's C library. |

[Parent context](bun-patch-series.md).

[Ledger scope and pinned revisions](scope.md).

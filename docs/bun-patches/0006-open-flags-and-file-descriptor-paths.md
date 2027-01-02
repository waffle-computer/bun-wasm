### 0006 open flags and file descriptor paths

File `0006-wasm-openat-access-mode-and-fd-paths-on-wasi.patch`. Class **Port**.

`src/sys/lib.rs` supplies `O_RDONLY` when an open has no access-mode bits: WASI's `O_RDONLY` is nonzero, so an `O_DIRECTORY`-only open fails with `EINVAL` without it. `get_fd_path` reads the link `/proc/self/fd/N`, as on Linux.


## Classification

| Patch or source | Class | Change |
| --- | --- | --- |
| [0006](#0006-open-flags-and-file-descriptor-paths) | Port | Adapt WASI open flags and read the paths of descriptors from `/proc`. |

[Parent context](bun-patch-series.md).

[Ledger scope and pinned revisions](scope.md).

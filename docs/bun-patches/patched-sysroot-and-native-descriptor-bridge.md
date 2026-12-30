## Patched sysroot and native descriptor bridge

Class **Port**, with an original local build wrapper and native runtime adapter. The C library is
Waffle's and nothing of it is copied into this repository. Waffle publishes it from its own repository
and names the release, the commit and the archive hashes in `scripts/wasi-libc.json` of the package
`@waffle-os/runtime`. `scripts/build-wasi-libc.sh` in the same package downloads and verifies the library.
`scripts/waffle-release-inputs.json` records the package's archive URL, SHA-256 and size, its source
commit and the hashes of those two files. `scripts/waffle-release-inputs.ts` checks the installed
package against that record before a build uses it.

`scripts/build-wasi-sysroot.ts` runs the installer and adds what the WASI SDK has for C++: the headers,
the target's own headers and the libraries without exceptions. They are copies, so the sysroot stays
whole when its folder moves. The library needs WASI SDK 35. The receipt `bun-wasm-sysroot.json` has the
library's commit, the SDK's VERSION, a digest of the C++ parts and one of every file beside it. A second run
compares all of that with the package, the SDK and the files on disk, and refuses a difference. It never
replaces an existing folder. Another version of the runtime with the same library reuses the sysroot.
`--inputs` prints the digest of what is known before the library is there, so CI can choose a cache before it restores one.
The wrapper claims an atomic output lock and stages next to the destination.

`WAFFLE_DEV_SYSROOT` names a folder with a library that was built locally, one folder per target, the
same setting that Waffle's own tools read. Its receipt says `local` instead of a commit. A guest build
accepts such a sysroot only with `BUN_WASM_KIT`, which also chooses the runtime and has the sysroot.

Waffle keeps processes, sockets and file locks in the objects `waffle-process.o`, `waffle-sockets.o` and
`waffle-locks.o`. `env.sh` links them into every guest, and a library without them is refused.

Every guest and native C/C++ consumer receives that sysroot explicitly, while Rust self-contained libc
remains disabled. The Yarr and ICU side uses the same receipt boundary:
`yarr/build-icu.sh` fingerprints the ICU source, wasi-sdk VERSION, sysroot receipt, compiler
versions, effective host compiler commands and paths, compiler/include/linker environment, and build
script before accepting an existing cache; a failed compiler probe or missing or mismatched receipt on a
nonempty cache is an error rather than a silent reuse of older libc inputs. `yarr/common.sh` extends
the Yarr input fingerprint with that receipt and the effective toolchain. Each guest build also checks that the clean
imported Bun tree matches the checked-in patch series before compilation. Its final optimized Wasm
gets the shared [guest build receipt](../guest-build-receipts.md), recording the vendor commit/tree,
sysroot receipt hash and exact artifact hash/size. The build refuses a source or input-receipt
change before writing that sidecar; browser acceptance and publication can consume the same format.

`crates/bunwasm-runtime/src/natives.rs` is original bun-wasm code, not a copied wasi-libc or Node
implementation. Its open-file table stores real descriptors, allowing inherited fd3/fd4 resources
to use the same read/write/fstat/ftruncate namespace and preserving shared open-file cursors. Empty
reads and writes validate descriptors, negative closes return EBADF, interrupted writes retry, and later failures return committed partial
progress. Direct writes flush both output streams first because inherited descriptors can alias
stdout or stderr. Native inherited fstat preserves the libc mode, including pipes and devices.
On WASI, preview1 has no FIFO tag. After the ordinary fstat capability check, the original
adapter consults `runtime_proc.fd_kind` and restores FIFO bits only for an explicit pipe kind.
UNKNOWN remains unknown rather than becoming a pipe. Device, socket and filesystem modes
and metadata capability errors remain intact. Waffle grants FD_FILESTAT_GET to both pipe endpoints; inherited
descriptors keep those exact rights, so the real pipe-fstat controls succeed without bypassing
metadata capability checks. No upstream implementation or new binding dependency is copied.
The original `src/js/node_fs.js` Stats predicates test those type bits rather than hard-coding false.
Its public readSync and callback read validate buffer/offset/length arguments, then return zero before
invoking the native for a zero-byte request, as native Node and Bun do even on a closed descriptor.
A zero-byte request allows an offset beyond the buffer, and follows Bun in ignoring its position.
Direct native empty reads still validate the descriptor.
The original `natives/descriptor_read.rs` helper bounds scratch capacity by a regular
file's positive size and explicit position or shared cursor. It still performs one
read or pread at EOF so descriptor rights and offsets reach syscall validation.
Missing metadata or cursor rights, nonregular descriptors and zero-sized regular
metadata retain the requested capacity and single-read behavior. Procfs files can
report zero while returning data. No upstream implementation is copied.
FileHandle.read checks the handle's closed state first, so closing a handle cannot be hidden by that
public short-circuit. A parity table distinguishes these reads from empty writes, which still fail
with EBADF. These are original adapters, not copied Node or Bun implementations.
The browser process controls create a real filesystem file and inherited pipe, verify shared open-file
cursors and pipe/device metadata, reject empty writes to closed descriptors, and preserve buffered
output ordering across direct fd aliases in Chromium, Firefox and WebKit. The package installer uses exclusive marker creation and rolls back only paths
it created. A borrowed public FilesystemClient observes each mutation's own completion, including
exclusive-create EEXIST, and is disposed after success or failure. The page-side resolvePath ordering
primitive makes earlier undrained writes visible without consuming the caller-owned sticky failure.
A matching concurrent marker is shared; unrelated page failures remain available to the caller's
explicit drain in either request ordering. The formerly expected-failing libc controls are now
strict successes in that earlier descriptor-bridge validation: all 18 scenarios passed
without retries in each of Chromium, Firefox and WebKit for browser, the browser artifacts.
This supersedes the historical expected-failure notes for earlier pins below and above.

The earlier descriptor-bridge validation captured host intrinsics and shared-view identities. Its measured
core closure is 24,744 B minified / 8,073 B gzip; the core gate is now a tight 8,192 B gzip.
The captured-intrinsics module is classified with eager reservation/control primitives, not the
lazy process supervisor. Test-only wait, notify and outcome instrumentation uses module injection
or a pre-import fixture observer; no production mutable hook or export was added.


## Classification

| Patch or source | Class | Change |
| --- | --- | --- |
| [Patched sysroot, native descriptor bridge and Yarr inputs](#patched-sysroot-and-native-descriptor-bridge) | Port | Take Waffle's C library through the installer in its package, link its objects for processes, sockets and file locks, keep inherited WASI descriptors in the runtime's real fd namespace with shared offsets, and reject stale ICU/JSC inputs through exact receipts. |

[Ledger scope and pinned revisions](scope.md).

CI release retrieval uses the original `scripts/ci-release-download.ts` host adapter.
With the ephemeral job token, it resolves the exact release URL through GitHub's
release-asset API. Only API requests carry authorization; signed asset redirects
receive no credentials. Its public byte cache uses SHA-256 of the entire original
URL. The native adapter still verifies the selected archive digest, size, host
interface, installed builder and source hashes on every use. No upstream code is
copied by this download adapter.

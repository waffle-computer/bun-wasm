# Guest build receipts

The build scripts check their source before compilation and write
`dist/<guest>.wasm.build.json` beside the final optimized artifact. The sidecar binds
an allowlisted source-input manifest to the guest's uncompressed SHA-256 and byte
count. It is not a full dependency closure, signature, or proof of build execution.

## Recorded inputs

`GuestBuildReceipt` in `scripts/guest-build-receipt.ts` retains `bunHead`, `bunTree`,
`sysrootReceiptSha256`, `artifactSha256`, and `artifactBytes`. It adds these fields:

- `sourceManifestSha256` hashes `JSON.stringify(sourceManifest)` in UTF-8.
- `sourceManifest.schema` is `1`.
- `sourceManifest.build` is `browser`, `pm`, `tools`, `quickjs`, `quickjs-minimal` or `jsc`.
  `scripts/guest-source-manifest.ts` has the features of each. The target is `wasm32-wasip1`, release mode.
- `sourceManifest.source.head` and `.tree` identify the committed repository.
- `sourceManifest.groups` contains named file inventories. Each entry records the
  relative path, SHA-256, and byte count of the bytes read from disk.
- `sourceManifest.tools` records resolved executable paths, executable hashes, and
  version output. Rust tools resolve through the checkout's active Rustup toolchain.
- `sourceManifest.omissions` states what the inventory does not establish.

The explicit groups cover these inputs:

- `repository`. Committed files under `crates`, `third_party`, `scripts`, `patches`,
  `jsc`, and `.cargo`, plus Cargo manifests/lockfile, Rust toolchain, `env.sh`,
  `package.json`, and `bun.lock`. Working bytes must match each committed Git blob,
  including when Git's `assume-unchanged` flag hides an edit from status.
- `bun`. Imported `src`, Cargo manifests/lockfile, generated `build/debug/codegen`,
  and the installed lol-html and rust-argon2 trees. `sync-bun.sh --check` still
  requires the committed Bun tree to match the pinned source and patch series.
- `boringssl`. The selected source's CMake inputs, headers, crypto, generated code,
  third-party sources, and utility sources. Tools-only builds consume it through
  `bunwasm-glue`.
- `waffle-libc`. The installed package metadata, libc builder, and preopen patch.
- `sysroot`. The existing sysroot receipt and actual `include` and `lib` contents,
  including SDK overlays. The top-level receipt hash must match this inventory.
  Its builder, patch, SDK version, and libc hashes must match the installed bytes.
- `sdk`. SDK version and Clang resource files. SDK compiler, archiver, linker,
  Rust compiler/Cargo, Bun, CMake, and Ninja identities are recorded. Optimizer
  identity follows the selected profile as described below.
  Rust target-library bytes have their own `rust-target` group.
- `jsc-prebuild`. JSC and tools builds also inventory the existing input stamp,
  compiler database, copied toolchain/shim inputs, and linked archives. The JSC
  embedding receipt remains separate. Tools builds also inventory their directly
  compiled Yarr source tree, generated Unicode source, and option defaults.

Groups are bounded source/config supersets, not compiler-observed dependency lists.
Cargo registry/git cache bytes, ambient environment, user/global Cargo configuration,
host shared libraries, intermediate-cache provenance, and full WebKit/ICU header
and prebuild source closure are known omissions. The Waffle browser runtime is not
compiled into the guest. Only its libc inputs belong to this manifest.

## Build and publication rules

Repository source must be committed and clean. Dirty or inconsistent source is
rejected; these entry points do not offer a synthetic-source mode. Synthetic test
receipts are explicitly labeled and prove only the utility behavior.

The build stores its start snapshot in a temporary file, not a large command-line
argument. All source inventories and tool identities must match at build end.
The temporary file is removed on success, failure, or interruption. The artifact
name must match the selected build. Hashes cover final uncompressed Wasm, not Cargo
intermediates or gzip transfer bytes.

No receipt is inferred or upgraded for an existing artifact. Build it again from the
intended commit.

A publication takes the receipts from the CI run together with the files, and refuses a file that
does not match its own ([Publish Bun's programs](program-publishing.md)).

## Selected source and executables

Qualified entry points reject `BUNWASM_JS_OVERRIDE_DIR`, including an explicitly
empty value. Development source overrides do not receive committed-source receipts.
Imported Bun's tracked `src`, `Cargo.toml`, and `Cargo.lock` bytes must match their
committed blobs even with `assume-unchanged` or `skip-worktree`. Checks disable Git's
optional index refresh. They do not clear flags or rewrite a borrowed index.
The BoringSSL inventory includes both directly compiled decrepit translation units
and their directly included `decrepit/macros.h` header.

Before the guest compiler runs, `guest-build-receipt.ts environment` resolves the
active Rustup compiler and Cargo, the compiler sysroot's host `rust-lld`, and Node's
reported `process.execPath`. The shell entry points use the absolute Cargo path,
set `RUSTC` and the target linker to those executables, and prepend the real Node
binary directory to PATH. The same resolver supplies the receipt inventory.
Unresolved explicit compiler dispatchers, compiler wrappers, alternate target
linkers, and linker overrides in Rust flags are refused. No version-skew fallback
is provided. SDK `wasm-ld` remains recorded separately from Rust's actual linker.

Matching start and end snapshots detect persistent drift. They do not detect an
input changed during compilation and restored before the end snapshot.

Imported Bun symlinks must keep their committed link text and resolve inside the
imported repository. The consumed-source inventory follows those links and hashes
the target files. This permits Bun's committed documentation and CLI links without
accepting hidden retargeting or links to source outside that repository. The main
repository group continues to reject source symlinks.

## Bun's programs in CI

The job `Bun's programs` runs `scripts/build-bun-browser.sh`, `build-bun-pm.sh` and
`build-bun-tools.sh` once. `bun-browser.wasm` uses the standard `browser` recipe, including
`engine-host,bun-transpiler,bun-build` and the required optimizer. Each recipe captures its
own source and selected tools and writes the original receipt beside the final optimized Wasm.
`scripts/prepare-guest.ts` then prepares the file for the kernel and writes `*.prepared.json`.

`scripts/ci-browser-program.ts` checks exact `browser`, `pm` and `tools` labels, artifact bytes,
companions, a common composing source and that each program was prepared. Then it exports the
raw bytes and unchanged receipts as `browser-program`. The jobs that run the programs in
Chromium, Firefox and WebKit check it again and use these files.

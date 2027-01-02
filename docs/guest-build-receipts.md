# Guest build receipts

Every build produces a Wasm executable, a preparation receipt and a build receipt. For example, `bun-browser.prepared.json` tells Waffle how to start `bun-browser.wasm`. The separate `bun-browser.wasm.build.json` binds the prepared file to its sources.

## Recorded inputs

Before Cargo starts, [the collector](../scripts/guest-source-manifest.ts) records the repository commit and tree, Bun's patched checkout, generated files, the Waffle libc builder, the sysroot, BoringSSL, the SDK, Rust libraries and compiler tools. Tools builds also record the Yarr inputs and support libraries. Each file entry has a path, byte count and SHA-256 digest.

The collector checks the same inputs after preparation. A change to the commit, source files, compiler or sysroot prevents publication of a new receipt. The snapshots cannot detect a change undone between observations. They omit registry caches, ambient configuration and intermediate builds.

## Delivery

[The CI verifier](../scripts/ci-browser-program.ts) checks the recipe, source identity, manifest digest, executable length and hash, and the preparation receipt for each of the three programs. They must use the same Bun checkout and sysroot. It rejects debug names and unexpected shared memory. It writes the verified files and a delivery manifest together. [Publishing](program-publishing.md) checks them again before upload.

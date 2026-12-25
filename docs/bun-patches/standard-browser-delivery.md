# Delivery of Bun's programs in CI

These are original repository adapters. No upstream source is copied or adapted,
so they have no upstream source path or revision. The original receipts retain
the imported Bun revision and native identities.

| Source | Class | Change and reason |
| --- | --- | --- |
| `scripts/build-bun-browser.sh` | Original adapter | Keep Cargo locked in the maintained standard recipe. The feature tuple and optimizer are unchanged. |
| `scripts/ci-browser-program.ts` | Original adapter | Check the build labels, raw bytes, companion contracts and composing source of `bun-browser.wasm`, `bun-pm.wasm` and `bun-tools.wasm`, and that each was prepared for the kernel. Then copy them with their original receipts. |
| `scripts/ci-program-delivery.ts` | Original adapter | Write verified program files and delivery metadata into a new directory. Remove only that directory on a failed write. |
| `.github/workflows/ci.yml` | Original adapter | Build the three programs once and hand them to the jobs that run them in a page. |

The artifact `browser-program` contains the programs, their unchanged build receipts, the
`*.prepared.json` files, source head and tree, and the identity of each file. The jobs
check it again after the download. The guest includes `engine-host,bun-transpiler,bun-build`
and its normal optimizer.

C1 keeps its separate unoptimized `source-cache-browser` recipe. Its receipt
cannot satisfy the standard check.

# Bounded descriptor reads

Class **Host feature**. Original adapter. No upstream source is copied.

`node_fs.js` fills a borrowed view in pieces of at most 1 MiB for large regular files. The [browser fixture](../../tests/fixtures/fs-read-tail/index.ts) checks partial reads, offsets, callback identity and the shared cursor.

`engine_host/io_copy_tests.rs` sends a 40 MiB request through the browser codec in pieces and measures Rust allocations. Its positive control copies the whole file before the first call. `scripts/node-fs-readv.test.ts` counts native requests and checks that an attempted whole-destination copy fails before the first read.

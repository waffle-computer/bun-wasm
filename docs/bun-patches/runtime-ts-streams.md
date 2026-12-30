# Web Streams

Class **Host feature**. Original adapter. No upstream source is copied.

`crates/bunwasm-runtime/src/js/streams.ts` reads the Worker's Web Streams constructors and supplies the local compression wrappers. `web/tests/runtime-streams.test.ts` checks type contracts, source positions and constructor identity. See [native stream completion](native-browser-stream-completion.md).

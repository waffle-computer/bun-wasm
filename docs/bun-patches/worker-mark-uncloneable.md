## Objects marked as uncloneable

Class **Adapted implementation**. `markAsUncloneable` of `node:worker_threads` is in
`crates/bunwasm-runtime/src/js/worker_threads.ts`; `structured_clone.ts` and `worker_codec.ts` look at the mark.

- **Upstream:** Bun `f11d283c`, `src/js/node/worker_threads.ts`, `src/jsc/bindings/webcore/Worker.cpp` and
  `SerializedScriptValue.cpp`.
- **Same as upstream:** a marked object anywhere in a message is a `DataCloneError`. The mark means nothing for a buffer or a
  view of one, and a primitive is ignored. Node still clones marked arrays, dates and maps; Bun doesn't, and neither does this.
- **Changed:** the mark is an entry of a `WeakSet`, not a private name on the object, because the browser's engine has no private
  names for its embedder.
- **Why it exists:** undici calls it for its own classes while it is loaded, so without it no program with undici 7 or 8 starts.

`tests/fixtures/worker-mark-uncloneable` has the output of Bun on Linux.

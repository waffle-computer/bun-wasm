// The structured clone of a value as a graph of plain JSON, for one that leaves this process as text or bytes: `node:v8`
// and advanced messages of a child process. The memory of one process means nothing to another, so shared memory goes as
// a copy, as in Bun, and ports can't go at all.
(function (internal: BunWasm.Internal): BunWasm.WorkerCodec {
  "use strict";
  const { Boolean } = internal.primordials;
  const { DOMException } = internal.web;
  const { Buffer } = internal.require("buffer");
  return internal.require("worker_codec").create({
    copiesShared: true,
    buffer: { isBuffer: value => Buffer.isBuffer(value), from: (buffer, offset, length) => Buffer.from(buffer, offset, length) },
    isPort: value => Boolean(internal.isMessagePort?.(value)),
    prepare() { throw new DOMException("MessagePort cannot be serialized", "DataCloneError"); },
    restore() { throw new DOMException("MessagePort cannot be deserialized", "DataCloneError"); },
    activate() {},
  });
})

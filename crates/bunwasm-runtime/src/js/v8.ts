(function (internal: BunWasm.Internal) {
  "use strict";
  const { Boolean } = internal.primordials;
  const { Buffer } = internal.require("buffer");
  const prefix = "bun-wasm:structured\0";
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const codec = internal.require("worker_codec").create({
    buffer: { isBuffer: value => Buffer.isBuffer(value), from: (buffer, offset, length) => Buffer.from(buffer, offset, length) },
    isPort: value => Boolean(internal.isMessagePort?.(value)),
    prepare() { throw new DOMException("MessagePort cannot be serialized", "DataCloneError"); },
    restore() { throw new DOMException("MessagePort cannot be deserialized", "DataCloneError"); },
    activate() {},
  });
  function serialize(value: unknown): BunWasm.BufferBytes {
    return Buffer.from(prefix + JSON.stringify(codec.encode(value)));
  }
  /** Asks the getter of the class, which an object that only looks like one does not pass. */
  function brand<Kind>(prototype: Kind) {
    const read = Object.getOwnPropertyDescriptor(prototype, "byteLength")!.get!;
    return (value: unknown): value is Kind => {
      try {
        read.call(value);
        return true;
      } catch {
        return false;
      }
    };
  }
  const isBuffer = brand(ArrayBuffer.prototype);
  const isShared = brand(SharedArrayBuffer.prototype);
  function bytesOf(view: ArrayBufferView) {
    const bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
    return isShared(view.buffer) ? bytes.slice() : bytes;
  }
  function inputBytes(value: unknown) {
    // Some browsers decode no text from shared memory.
    if (isShared(value)) return new Uint8Array(value).slice();
    if (ArrayBuffer.isView(value)) return bytesOf(value);
    if (!isBuffer(value)) throw new TypeError("First argument must be an ArrayBuffer");
    return new Uint8Array(value);
  }
  function deserialize(value: unknown): unknown {
    const bytes = inputBytes(value);
    if (bytes.length === 0) return null; // As Bun reads no bytes.
    const text = decoder.decode(bytes);
    if (!text.startsWith(prefix)) throw new TypeError("Unable to deserialize data.");
    return codec.decode(JSON.parse(text.slice(prefix.length)));
  }
  return { serialize, deserialize };
})

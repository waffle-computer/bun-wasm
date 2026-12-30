const clone = globalThis.structuredClone.bind(globalThis);
const memoryBuffers = new WeakSet<object>();
const memoryPrototype = WebAssembly.Memory.prototype;
const descriptor = Object.getOwnPropertyDescriptor(memoryPrototype, "buffer");
const getBuffer = descriptor?.get;
if (!descriptor || !getBuffer) throw new Error("Missing WebAssembly memory buffer getter");
function known(buffer: unknown) {
  if (buffer !== null && typeof buffer === "object") memoryBuffers.add(buffer);
  return buffer;
}
Object.defineProperty(memoryPrototype, "buffer", { ...descriptor, get() { return known(getBuffer.call(this)); } });
// Chromium and Firefox have detached the buffers before it when they refuse one of these, so it has to be known in advance.
for (const name of ["toFixedLengthBuffer", "toResizableBuffer"]) {
  const method = Object.getOwnPropertyDescriptor(memoryPrototype, name);
  if (typeof method?.value !== "function") continue;
  const original: () => unknown = method.value;
  Object.defineProperty(memoryPrototype, name, { ...method, value: { [name]() { return known(original.call(this)); } }[name] });
}

export function isWasmMemoryBuffer(value: unknown) {
  return value !== null && typeof value === "object" && memoryBuffers.has(value);
}

export function transferArrayBuffers(buffers: ArrayBuffer[]) {
  for (const buffer of buffers) {
    if (memoryBuffers.has(buffer)) throw new DOMException("WebAssembly memory is not transferable", "DataCloneError");
    new Uint8Array(buffer);
  }
  clone(undefined, { transfer: buffers });
}

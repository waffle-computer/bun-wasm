import { expect, test } from "bun:test";
import { isWasmMemoryBuffer, transferArrayBuffers } from "../src/buffer-transfer.ts";

// An engine may have detached the buffers before it when it refuses one that belongs to a memory. So those are known in advance.

type MemoryBuffers = WebAssembly.Memory & { toFixedLengthBuffer(): ArrayBuffer; toResizableBuffer(): ArrayBuffer };
const ways: Record<string, (memory: MemoryBuffers) => ArrayBuffer> = {
  buffer: memory => memory.buffer,
  toFixedLengthBuffer: memory => memory.toFixedLengthBuffer(),
  toResizableBuffer: memory => memory.toResizableBuffer(),
};
for (const [name, bufferOf] of Object.entries(ways)) test(`the buffer of a memory is known by ${name}, and nothing is given away with it`, () => {
  const memory = new WebAssembly.Memory({ initial: 1, maximum: 2 }) as MemoryBuffers, plain = new ArrayBuffer(8), attached = bufferOf(memory);
  expect(isWasmMemoryBuffer(attached)).toBe(true);
  expect(() => transferArrayBuffers([plain, attached])).toThrow("WebAssembly memory is not transferable");
  expect([plain.byteLength, attached.byteLength]).toEqual([8, 65536]);
});

test("the methods of a memory look as they did", () => {
  for (const name of ["toFixedLengthBuffer", "toResizableBuffer"]) {
    const method = Reflect.get(WebAssembly.Memory.prototype, name) as () => unknown;
    expect([method.name, method.length, "prototype" in method]).toEqual([name, 0, false]);
    expect(() => method.call({})).toThrow(TypeError);
  }
});

import { expect, test } from "bun:test";
import { sourceCodec } from "./fixtures/shared-objects/source-runtime";

// How a message holds shared memory and compiled modules: they go beside its text, and nodes name them by number.

const emptyModule = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]);
const PAGE = 65536;
function values() {
  return { module: new WebAssembly.Module(emptyModule), memory: new WebAssembly.Memory({ initial: 1, maximum: 2, shared: true }) };
}
const copy = <T>(objects: T): T => structuredClone(objects);
/** What is left of a message once its text has gone through a pipe. */
function throughPipe(graph: BunWasm.WorkerGraph): BunWasm.WorkerGraph {
  return { ...JSON.parse(JSON.stringify({ root: graph.root, nodes: graph.nodes })), objects: graph.objects };
}

test("a message keeps its aliases and shares its memory", () => {
  const input = values(), codec = sourceCodec(copy), buffer = new SharedArrayBuffer(8);
  const graph = codec.encode({ ...input, alias: input.memory, moduleAlias: input.module, buffer, view: new Int32Array(buffer, 4) });
  const value = codec.decode(throughPipe(graph)) as typeof input & { alias: unknown; moduleAlias: unknown; buffer: SharedArrayBuffer; view: Int32Array };
  expect(value.memory).toBeInstanceOf(WebAssembly.Memory);
  expect(value.memory).not.toBe(input.memory);
  expect(value.alias).toBe(value.memory);
  expect(value.module).toBeInstanceOf(WebAssembly.Module);
  expect(value.moduleAlias).toBe(value.module);
  expect(value.view.buffer).toBe(value.buffer);
  expect(value.view.byteOffset).toBe(4);
  Atomics.store(new Int32Array(value.memory.buffer), 0, 42);
  Atomics.store(value.view, 0, 43);
  expect(Atomics.load(new Int32Array(input.memory.buffer), 0)).toBe(42);
  expect(Atomics.load(new Int32Array(buffer), 1)).toBe(43);
});

test("a buffer that is a memory's own is that one again, before and after the memory grows", () => {
  const { memory } = values(), codec = sourceCodec(copy);
  for (const pages of [1, 2]) {
    if (pages === 2) memory.grow(1);
    const value = codec.decode(codec.encode({ buffer: memory.buffer, view: new Int32Array(memory.buffer), memory })) as { buffer: unknown; view: Int32Array; memory: WebAssembly.Memory };
    expect(value.buffer).toBe(value.memory.buffer);
    expect(value.view.buffer).toBe(value.memory.buffer);
    expect(value.memory.buffer.byteLength).toBe(pages * PAGE);
  }
});

test("a memory may grow while its message is under way", () => {
  const { memory } = values(), codec = sourceCodec(copy);
  const graph = codec.encode({ memory, view: new Uint8Array(memory.buffer) });
  memory.grow(1);
  const value = codec.decode(graph) as { memory: WebAssembly.Memory; view: Uint8Array };
  expect(value.memory.buffer.byteLength).toBe(2 * PAGE);
  expect(value.view.length).toBe(PAGE);
});

test("what can't be shared is refused before anything is copied", () => {
  let copies = 0;
  const codec = sourceCodec(objects => { copies++; return objects; }), input = values();
  expect(() => sourceCodec().encode(input)).toThrow("can not be cloned");
  expect(() => sourceCodec().encode(new SharedArrayBuffer(8))).toThrow("can not be cloned");
  expect(() => codec.encode(new WebAssembly.Memory({ initial: 1 }))).toThrow("can not be cloned");
  expect(() => codec.encode(input, [input.module])).toThrow("Invalid transferable object");
  expect(() => codec.encode(input, [input.memory])).toThrow("Invalid transferable object");
  expect(() => codec.encode({ ...input, bad() {} })).toThrow("can not be cloned");
  expect(copies).toBe(0);
});

test("a browser that refuses to share leaves the transferred buffers alone", () => {
  const codec = sourceCodec(() => { throw new DOMException("not isolated", "DataCloneError"); }), moved = new ArrayBuffer(4);
  expect(() => codec.encode({ shared: new SharedArrayBuffer(8), moved }, [moved])).toThrow("not isolated");
  expect(moved.byteLength).toBe(4);
});

test("messages that wait in a transferred port bring their own objects along", () => {
  const first = new SharedArrayBuffer(4), waiting = new SharedArrayBuffer(8), restored: BunWasm.PortSnapshot[] = [];
  const port = {};
  const queued = sourceCodec(copy).encode(waiting);
  const snapshot = { id: "a", peer: "b", version: 1, sent: 0, received: 0, queue: [], pending: [[0, queued] as [number, BunWasm.WorkerGraph]], closing: null, closed: false };
  const codec = sourceCodec(copy, {
    isPort: value => value === port,
    prepare: () => ({ snapshot, validate() {}, commit() {} }),
    restore(value) { restored.push(value); return {}; },
  });
  codec.decode(throughPipe(codec.encode({ first, port }, [port])));
  const [, graph] = restored[0]!.pending[0]!;
  const value = sourceCodec(copy).decode(graph) as SharedArrayBuffer;
  new Uint8Array(value)[7] = 9;
  expect(value.byteLength).toBe(8);
  expect(new Uint8Array(waiting)[7]).toBe(9);
});

test("text that doesn't fit its objects fails before a port is made", () => {
  let restored = 0;
  const codec = sourceCodec(copy, { restore() { restored++; } }), { module, memory } = values();
  const snapshot = { id: "a", peer: "b", version: 1, sent: 0, received: 0, pending: [], closing: null, closed: false };
  const buffer = new SharedArrayBuffer(8);
  const refused: [node: unknown, ...objects: unknown[]][] = [
    [["shared", 0, 8]],
    [["shared", 1, 8], buffer],
    [["shared", 0, 9], buffer],
    [["shared", 0, 8], module],
    [["shared", 0, 8], new ArrayBuffer(8)],
    [["wasm-module", 0], buffer],
    [["wasm-module", 0, "more"], module],
    [["wasm-memory", 0], memory],
    [["wasm-memory", 0, 1], memory],
    [["wasm-memory", "0", 1], memory],
  ];
  for (const [node, ...objects] of refused) {
    const graph = { root: 0, nodes: [["array", 2, [["0", 1], ["1", 2]]], ["port", snapshot, 3], node, ["array", 0, []]], objects };
    expect(() => codec.decode(graph)).toThrow("Invalid worker message");
  }
  const outside = { root: 0, nodes: [["shared", 0, 8]], packed: [1, 1] };
  expect(() => codec.decode({ root: 0, nodes: [["port", { ...snapshot, pending: [[0, outside]] }, 1], ["array", 0, []]], objects: [buffer] })).toThrow("Invalid worker message");
  expect(restored).toBe(0);
});

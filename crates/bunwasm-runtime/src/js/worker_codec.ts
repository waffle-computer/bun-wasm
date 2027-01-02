(function (internal: BunWasm.Internal) {
  "use strict";
  const { Boolean } = internal.primordials;
  const { DOMException, EventTarget } = internal.web;
  type Graph = BunWasm.WorkerGraph;
  type Node = BunWasm.WorkerNode;
  type PackedGraph = BunWasm.PackedGraph;
  type SharedObject = BunWasm.SharedObject;
  type BufferNode = Extract<Node, ["node-buffer", number, number, number]>;
  const bufferByteLength = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, "byteLength")!.get!;
  const sharedByteLength = typeof SharedArrayBuffer === "function" ? Object.getOwnPropertyDescriptor(SharedArrayBuffer.prototype, "byteLength")!.get! : null;
  const { entries: mapEntries } = Map.prototype, { values: setValues } = Set.prototype;
  const { next: nextEntry } = new Map<unknown, unknown>().entries(), { next: nextValue } = new Set<unknown>().values();
  /** The members themselves: a subclass, a getter or the program may have changed what these methods answer. */
  function membersOf(map: Map<unknown, unknown>): () => IteratorResult<[unknown, unknown], undefined> {
    const members = mapEntries.call(map);
    return () => nextEntry.call(members);
  }
  function valuesOf(set: Set<unknown>): () => IteratorResult<unknown, undefined> {
    const members = setValues.call(set);
    return () => nextValue.call(members);
  }
  const tag = (value: object) => Object.prototype.toString.call(value).slice(8, -1);
  const errors: Record<string, ErrorConstructor> = { Error, TypeError, RangeError, SyntaxError, ReferenceError, URIError, EvalError };
  const views: Record<string, (buffer: ArrayBufferLike, offset: number, bytes: number) => ArrayBufferView> = {
    Int8Array: (b, o, n) => new Int8Array(b, o, n), Uint8Array: (b, o, n) => new Uint8Array(b, o, n),
    Uint8ClampedArray: (b, o, n) => new Uint8ClampedArray(b, o, n),
    Int16Array: (b, o, n) => new Int16Array(b, o, n / 2), Uint16Array: (b, o, n) => new Uint16Array(b, o, n / 2),
    Int32Array: (b, o, n) => new Int32Array(b, o, n / 4), Uint32Array: (b, o, n) => new Uint32Array(b, o, n / 4),
    Float16Array: (b, o, n) => new Float16Array(b, o, n / 2), Float32Array: (b, o, n) => new Float32Array(b, o, n / 4), Float64Array: (b, o, n) => new Float64Array(b, o, n / 8),
    BigInt64Array: (b, o, n) => new BigInt64Array(b, o, n / 8), BigUint64Array: (b, o, n) => new BigUint64Array(b, o, n / 8),
    DataView: (b, o, n) => new DataView(b, o, n),
  };
  function isArrayBuffer(value: unknown): value is ArrayBuffer {
    try { bufferByteLength.call(value); return true; }
    catch { return false; }
  }
  function isSharedBuffer(value: unknown): value is SharedArrayBuffer {
    if (!sharedByteLength) return false;
    try { sharedByteLength.call(value); return true; }
    catch { return false; }
  }
  function cloneError(message = "The object can not be cloned.") { return new DOMException(message, "DataCloneError"); }
  const sharedTags = new Set(["SharedArrayBuffer", "Symbol", "WebAssembly.Module", "WebAssembly.Memory", "WebAssembly.Table", "WebAssembly.Global"]);
  /** By its tag alone, because every plain object comes here. */
  function isUncloneable(object: object) {
    const name = tag(object);
    if (name === "Object") return false;
    return object instanceof EventTarget || sharedTags.has(name) || internal.require("structured_clone").uncloneableTags.has(name);
  }
  /**
   * Walks a graph depth first without a call for every level, because a list of ten thousand linked
   * objects is an ordinary message and the stack of a browser's worker is small. `later` leaves the
   * children of a value for after it, and those of the latest value come first.
   */
  function walker() {
    /** Each takes one child, or tells that there is none left. */
    const open: (() => boolean)[] = [];
    function later(count: number, take: (at: number) => void) {
      let at = 0;
      if (count) open.push(() => at < count && (take(at++), true));
    }
    return {
      later,
      laterWhile(takeNext: () => boolean) { open.push(takeNext); },
      finish() {
        for (let top = open.at(-1); top; top = open.at(-1)) if (!top()) open.pop();
      },
    };
  }
  const { LONGEST_TEXT, TOO_LARGE } = internal.require("message_lines");
  function tooLarge() { return cloneError(TOO_LARGE); }
  /** The root and the nodes as JSON. An engine has errors of its own for a text that is too long for it. */
  function textOf({ root, nodes }: Graph) {
    let text = "";
    try { text = JSON.stringify({ root, nodes }); }
    catch { throw tooLarge(); }
    if (text.length > LONGEST_TEXT) throw tooLarge();
    return text;
  }
  /** Bytes go through the guest's memory in pieces of this size, because it is small and never shrinks. */
  const PIECE = 3 * 2 ** 20, PIECE_TEXT = PIECE / 3 * 4;
  function base64Of(bytes: Uint8Array) {
    let text = "";
    for (let at = 0; at < bytes.length; at += PIECE) text += internal.native.base64Encode(bytes.subarray(at, at + PIECE), false);
    return text;
  }
  function decodeInto(bytes: Uint8Array<ArrayBuffer>, text: string) {
    for (let at = 0, piece = 0; piece < text.length; piece += PIECE_TEXT, at += PIECE) bytes.set(internal.native.base64Decode(text.slice(piece, piece + PIECE_TEXT)), at);
    return bytes;
  }
  // Runtime objects that travel by value: a Blob as its bytes, and a CryptoKey as its record,
  // which the receiving realm's crypto module rebuilds.
  function hostObjectNode(object: object, base64: (bytes: Uint8Array) => string): Node | undefined {
    if (object instanceof Blob) return ["blob", base64(object._bytes()), object.type];
    const keyRecord = internal.crypto?.serializeKey?.(object);
    return keyRecord === undefined ? undefined : ["crypto-key", keyRecord];
  }
  function create(hooks: BunWasm.WorkerCodecHooks): BunWasm.WorkerCodec {
    const copyShared = hooks.copyShared;
    function prepare(value: unknown, transfer?: unknown, { source, asText = false }: BunWasm.WorkerMessageOptions = {}) {
      const processEnv = internal.require("process").env;
      const list = transfer == null ? [] : transfer;
      if (typeof list !== "object" || !(Symbol.iterator in list)) throw new TypeError("transferList must be iterable");
      const items = Array.from(list as Iterable<unknown>);
      const seen = new Set<unknown>();
      const buffers: ArrayBuffer[] = [];
      const ports = new Map<unknown, BunWasm.PortTransfer>();
      let least = 0;
      /** Refuses what is too large for a text before a copy of it takes up memory. */
      function count(characters: number) {
        least += characters;
        if (asText && least > LONGEST_TEXT) throw tooLarge();
      }
      function base64(bytes: Uint8Array) { count(bytes.length / 3 * 4); return base64Of(bytes); }
      function encodeBuffer(buffer: ArrayBuffer): Node {
        return ["buffer", base64(new Uint8Array(buffer)), buffer.resizable ? buffer.maxByteLength : 0];
      }
      /** What goes beside the text. A node says which of them it is by number. */
      const objects: SharedObject[] = [];
      function shared(object: SharedObject) {
        if (!copyShared) throw cloneError();
        return objects.push(object) - 1;
      }
      function sharedNode(buffer: SharedArrayBuffer): Node {
        if (hooks.copiesShared) return ["buffer", base64(new Uint8Array(buffer)), 0];
        return ["shared", shared(buffer), sharedByteLength!.call(buffer)];
      }
      function memoryNode(memory: WebAssembly.Memory, implicit: boolean): Node {
        if (!isSharedBuffer(memory.buffer)) throw cloneError();
        return ["wasm-memory", shared(memory), visit(memory.buffer, implicit)];
      }
      /** The objects of a message that waits in a port go among those of the message that takes the port along. */
      function pack({ root, nodes, objects: own }: Graph): PackedGraph {
        if (!own) return { root, nodes };
        const packed: PackedGraph["packed"] = [objects.length, own.length];
        for (const object of own) objects.push(object);
        return { root, nodes, packed };
      }
      function prepare(item: unknown) {
        if (internal.isMarkedAsUntransferable?.(item)) throw cloneError("Object is not transferable");
        if (!hooks.isPort(item)) throw cloneError("Invalid transferable object");
        if (ports.has(item)) return;
        const plan = hooks.prepare(item);
        if (plan.snapshot.id === source) throw cloneError("Transfer list contains source port");
        ports.set(item, plan);
      }
      for (const item of items) {
        if (seen.has(item)) throw cloneError("Transfer list contains a duplicate");
        seen.add(item);
        if (internal.isMarkedAsUntransferable?.(item)) throw cloneError("Object is not transferable");
        if (item instanceof ArrayBuffer) { new Uint8Array(item); buffers.push(item); continue; }
        prepare(item);
      }
      const nodes: Node[] = [];
      const { later, laterWhile, finish } = walker();
      const memory = new Map<object, number>();
      const bufferViews = new Map<ArrayBuffer, [BufferNode, ...BufferNode[]]>();
      const fullBuffers = new Set<ArrayBuffer>();
      function bufferView(view: ArrayBufferView, implicit: boolean): BufferNode {
        // A shared buffer has no pool of other Buffers in it, so all of it goes along.
        if (!isArrayBuffer(view.buffer)) return ["node-buffer", visit(view.buffer, implicit), view.byteOffset, view.byteLength];
        const node: BufferNode = ["node-buffer", 0, view.byteOffset, view.byteLength];
        const group = bufferViews.get(view.buffer);
        if (group) group.push(node);
        else bufferViews.set(view.buffer, [node]);
        node[1] = visit(view.buffer, implicit, true);
        return node;
      }
      function finishBufferViews(buffer: ArrayBuffer, group: [BufferNode, ...BufferNode[]]) {
        const index = group[0][1];
        if (fullBuffers.has(buffer)) { nodes[index] = encodeBuffer(buffer); return; }
        let start = group[0][2];
        let end = start + group[0][3];
        for (const node of group) {
          start = Math.min(start, node[2]);
          end = Math.max(end, node[2] + node[3]);
        }
        const bytes = new Uint8Array(end - start);
        for (const node of group) {
          bytes.set(new Uint8Array(buffer, node[2], node[3]), node[2] - start);
          node[2] -= start;
        }
        nodes[index] = ["buffer", base64(bytes), 0];
      }
      function entries(object: object, implicit: boolean): [string, number][] {
        const keys = Object.keys(object), found: [string, number][] = [];
        later(keys.length, at => { found.push([keys[at], visit(Reflect.get(object, keys[at]), implicit)]); });
        return found;
      }
      // A getter of a member can change the collection it is in, so the next member is looked up after it.
      function mapNode(map: Map<unknown, unknown>, implicit: boolean): Node {
        const next = membersOf(map), pairs: [number, number][] = [];
        /** The member whose key has been visited and whose value has not. */
        let half: [unknown, unknown] | null = null;
        laterWhile(() => {
          if (half) {
            pairs[pairs.length - 1][1] = visit(half[1], implicit);
            half = null;
            return true;
          }
          const { done, value } = next();
          if (done) return false;
          half = value;
          const key = visit(value[0], implicit);
          pairs.push([key, key]);
          return true;
        });
        return ["map", pairs];
      }
      function setNode(set: Set<unknown>, implicit: boolean): Node {
        const next = valuesOf(set), refs: number[] = [];
        laterWhile(() => {
          const { done, value } = next();
          if (done) return false;
          refs.push(visit(value, implicit));
          return true;
        });
        return ["set", refs];
      }
      function errorNode(error: Error, implicit: boolean): Node {
        const name: unknown = error.name;
        const message = `${error.message}`;
        const stack: unknown = error.stack;
        const cause = "cause" in error ? error.cause : undefined;
        const node: Node = ["error", typeof name === "string" ? name : "Error", message, typeof stack === "string" ? stack : null, 0];
        later(1, () => { node[4] = visit(cause, implicit); });
        return node;
      }
      function objectNode(object: object, implicit: boolean): Node {
        if (hooks.isPort(object)) {
          if (implicit) prepare(object);
          const plan = ports.get(object);
          if (!plan) throw cloneError("Object that needs transfer was found in message but not listed in transferList");
          const snapshot = plan.snapshot;
          const queue = visit(snapshot.queue, true);
          const meta = { id: snapshot.id, peer: snapshot.peer, version: snapshot.version, sent: snapshot.sent,
            received: snapshot.received, pending: snapshot.pending.map(([sequence, graph]): [number, PackedGraph] => [sequence, pack(graph)]),
            closing: snapshot.closing, closed: snapshot.closed };
          return ["port", meta, queue];
        }
        if (internal.isMarkedAsUncloneable?.(object)) throw cloneError();
        if (object === processEnv) return ["object", entries(object, implicit)];
        if (internal.isProxy?.(object)) throw cloneError();
        if (object instanceof WebAssembly.Table || object instanceof WebAssembly.Global) throw cloneError("WebAssembly tables and globals cannot be cloned");
        if (isSharedBuffer(object)) return sharedNode(object);
        if (object instanceof WebAssembly.Module) return ["wasm-module", shared(object)];
        if (object instanceof WebAssembly.Memory) return memoryNode(object, implicit);
        const hosted = hostObjectNode(object, base64);
        if (hosted) return hosted;
        if (isArrayBuffer(object)) return bufferViews.has(object) ? ["buffer", "", 0] : encodeBuffer(object);
        if (ArrayBuffer.isView(object) && hooks.buffer?.isBuffer(object)) return bufferView(object, implicit);
        if (ArrayBuffer.isView(object)) return ["view", tag(object), visit(object.buffer, implicit), object.byteOffset, object.byteLength];
        if (object instanceof Date) return ["date", String(object.getTime())];
        if (object instanceof RegExp) return ["regexp", object.source, object.flags];
        if (object instanceof Map) return mapNode(object, implicit);
        if (object instanceof Set) return setNode(object, implicit);
        if (object instanceof DOMException) return ["exception", object.name, object.message, object.stack ?? null];
        if (object instanceof Error) return errorNode(object, implicit);
        if (Array.isArray(object)) return ["array", object.length, entries(object, implicit)];
        if (object instanceof Number || object instanceof String || object instanceof Boolean || tag(object) === "BigInt") return ["boxed", visit(object.valueOf(), implicit)];
        if (isUncloneable(object)) throw cloneError();
        return ["object", entries(object, implicit)];
      }
      function visit(value: unknown, implicit = false, bufferView = false): number {
        if (typeof value === "function" || typeof value === "symbol") throw cloneError();
        if (value !== null && typeof value === "object") {
          if (hooks.buffer && !bufferView && isArrayBuffer(value)) fullBuffers.add(value);
          const known = memory.get(value);
          if (known !== undefined) return known;
        }
        const index = nodes.length;
        nodes.push(["undefined"]);
        if (value !== null && typeof value === "object") memory.set(value, index);
        let node: Node;
        switch (typeof value) {
          case "undefined": node = ["undefined"]; break;
          case "string": count(value.length); node = ["string", value]; break;
          case "number": node = ["number", Object.is(value, -0) ? "-0" : String(value)]; break;
          case "boolean": node = ["boolean", value]; break;
          case "bigint": node = ["bigint", String(value)]; break;
          case "object": node = value === null ? ["null"] : objectNode(value, implicit); break;
          case "function":
          case "symbol":
          default: throw cloneError();
        }
        nodes[index] = node;
        return index;
      }
      const root = visit(value);
      finish();
      for (const [buffer, group] of bufferViews) finishBufferViews(buffer, group);
      validateTransfers();
      const graph: Graph = { root, nodes };
      // Both of these can throw, and until they are over nothing has been given away.
      if (asText) graph.text = textOf(graph);
      if (copyShared && objects.length) graph.objects = copyShared(objects);
      let phase: "prepared" | "committed" | "aborted" = "prepared";
      function abort() { phase = "aborted"; }
      /** Gives away what is transferred. Nothing may be sent before this, because it can refuse. */
      function commit() {
        if (phase !== "prepared") throw cloneError("Worker transfer is no longer prepared");
        try {
          validateTransfers(); detachBuffers();
          for (const plan of ports.values()) plan.commit();
          phase = "committed";
        } catch (error) { abort(); throw error; }
      }
      function validateTransfers() {
        for (const plan of ports.values()) plan.validate();
        for (const buffer of buffers) {
          new Uint8Array(buffer);
          if (internal.native.isWasmMemoryBuffer?.(buffer)) throw cloneError("WebAssembly memory is not transferable");
        }
      }
      function detachBuffers() {
        try { internal.native.transferArrayBuffers(buffers); }
        catch { throw cloneError("ArrayBuffer is not detachable"); }
      }
      return { graph, commit, abort };
    }

    function decode(value: unknown) {
      const graph = validateGraph(value, 0, Boolean(hooks.buffer));
      const memory = new Map<number, unknown>();
      for (const [index, node] of graph.nodes.entries()) {
        if (node[0] === "wasm-memory") keepMemory(node, index);
      }
      function sharedBuffer(node: Extract<Node, ["shared", number, number]>) { return graph.objects![node[1]] as SharedArrayBuffer; }
      /** A memory and its buffer were copied each for itself. Here the buffer is that of the memory again. */
      function keepMemory(node: Extract<Node, ["wasm-memory", number, number]>, index: number) {
        const copy = graph.objects![node[1]] as WebAssembly.Memory;
        const backing = graph.nodes[node[2]], buffer: unknown = copy.buffer;
        memory.set(index, copy);
        if (backing[0] === "shared" && sharedByteLength!.call(buffer) === backing[2]) memory.set(node[2], buffer);
      }
      const restored: unknown[] = [];
      const { later, finish } = walker();
      // What these fill is in the memory already, so whatever refers to it finds it before it is full.
      function properties(target: object, entries: [string, number][]) {
        later(entries.length, at => {
          const [key, ref] = entries[at];
          Object.defineProperty(target, key, { value: read(ref), writable: true, configurable: true, enumerable: true });
        });
      }
      function restoreCause(error: Error, ref: number) {
        const cause = read(ref);
        if (cause !== undefined) Object.defineProperty(error, "cause", { value: cause, writable: true, configurable: true });
      }
      function readPort([, state, queued]: Extract<Node, ["port", ...unknown[]]>, index: number) {
        const queue: unknown[] = [];
        const pending = state.pending.map(([sequence, packed]): [number, Graph] => [sequence, unpack(packed, graph.objects)]);
        const port = hooks.restore({ ...state, queue, pending });
        memory.set(index, port); restored.push(port);
        // Left before the messages themselves, so it runs after them.
        let messages: unknown;
        later(1, () => { for (const message of messages as unknown[]) queue.push(message); });
        messages = read(queued);
        if (!Array.isArray(messages)) throw cloneError("Invalid port queue");
        return port;
      }
      function readNodeBuffer(node: BufferNode) {
        const adapter = hooks.buffer;
        if (!adapter) throw cloneError("Node Buffer decoding is unavailable");
        const buffer = read(node[1]);
        if (!(buffer instanceof ArrayBuffer)) throw cloneError("Invalid Node Buffer backing");
        return adapter.from(buffer, node[2], node[3]);
      }
      function readView(node: Extract<Node, ["view", string, number, number, number]>) {
        const buffer = read(node[2]);
        if (!isArrayBuffer(buffer) && !isSharedBuffer(buffer)) throw cloneError("Invalid typed array backing");
        return views[node[1]](buffer, node[3], node[4]);
      }
      function read(index: number): unknown {
        if (memory.has(index)) return memory.get(index);
        const node = graph.nodes[index];
        let result: unknown;
        switch (node[0]) {
          case "undefined": return undefined;
          case "null": return null;
          case "string": case "boolean": return node[1];
          case "number": return Number(node[1]);
          case "bigint": return BigInt(node[1]);
          case "blob": result = new Blob([decodeInto(new Uint8Array(binaryLength(node[1])), node[1])], { type: node[2] }); break;
          case "crypto-key": result = internal.crypto.deserializeKey(node[1]); break;
          case "date": result = new Date(Number(node[1])); break;
          case "regexp": result = new RegExp(node[1], node[2]); break;
          case "buffer": {
            const length = binaryLength(node[1]);
            const buffer = node[2] ? new ArrayBuffer(length, { maxByteLength: node[2] }) : new ArrayBuffer(length);
            decodeInto(new Uint8Array(buffer), node[1]); result = buffer; break;
          }
          case "shared": result = sharedBuffer(node); break;
          case "wasm-module": case "wasm-memory": result = graph.objects![node[1]]; break;
          case "node-buffer": result = readNodeBuffer(node); break;
          case "view": result = readView(node); break;
          case "array": { const array = new Array(node[1]); memory.set(index, array); properties(array, node[2]); return array; }
          case "object": { const object = {}; memory.set(index, object); properties(object, node[1]); return object; }
          case "map": { const map = new Map(); memory.set(index, map); later(node[1].length, at => { map.set(read(node[1][at][0]), read(node[1][at][1])); }); return map; }
          case "set": { const set = new Set(); memory.set(index, set); later(node[1].length, at => { set.add(read(node[1][at])); }); return set; }
          case "error": {
            const ErrorConstructor = Object.hasOwn(errors, node[1]) ? errors[node[1]] : Error;
            const error = new ErrorConstructor(node[2]); memory.set(index, error);
            Object.defineProperty(error, "stack", { value: node[3] === null ? undefined : node[3], writable: true, configurable: true });
            later(1, () => { restoreCause(error, node[4]); });
            return error;
          }
          case "exception": {
            result = new DOMException(node[2], node[1]);
            if (node[3] !== null) Object.defineProperty(result, "stack", { value: node[3], writable: true, configurable: true });
            break;
          }
          case "boxed": result = Object(read(node[1])); break;
          case "port": return readPort(node, index);
          default: { const exhaustive: never = node; throw cloneError(String(exhaustive)); }
        }
        memory.set(index, result);
        return result;
      }
      const result = read(graph.root);
      finish();
      for (const port of restored) hooks.activate(port);
      return result;
    }
    function encode(value: unknown, transfer?: unknown, options?: BunWasm.WorkerMessageOptions) {
      const plan = prepare(value, transfer, options); plan.commit(); return plan.graph;
    }
    return { encode, decode, prepare };
  }

  function unpack({ root, nodes, packed }: PackedGraph, objects: Graph["objects"] = []): Graph {
    return packed ? { root, nodes, objects: objects.slice(packed[0], packed[0] + packed[1]) } : { root, nodes };
  }

  function canonicalBase64(value: unknown): value is string {
    if (typeof value !== "string" || value.length % 4 !== 0) return false;
    // One expression for the whole text overflows the stack of V8's matcher at a few megabytes.
    const end = Math.max(0, value.length - 4);
    const stranger = value.search(/[^A-Za-z0-9+/]/);
    return (stranger < 0 || stranger >= end)
      && /^(?:[A-Za-z0-9+/]{4}|[A-Za-z0-9+/][AQgw]==|[A-Za-z0-9+/]{2}[AEIMQUYcgkosw048]=)?$/.test(value.slice(end));
  }
  function binaryLength(value: string) {
    return value.length / 4 * 3 - (value.endsWith("==") ? 2 : Number(value.endsWith("=")));
  }
  function validBuffer(node: unknown): node is ["buffer", string, number] {
    return Array.isArray(node) && node[0] === "buffer" && node.length === 3 && canonicalBase64(node[1])
      && counter(node[2]) && (node[2] === 0 || node[2] >= binaryLength(node[1]));
  }
  /** The text comes from another program, and so do the objects that it is about. */
  function validShared(node: unknown, objects: readonly unknown[]): node is ["shared", number, number] {
    if (!Array.isArray(node) || node.length !== 3 || node[0] !== "shared" || !counter(node[1]) || !counter(node[2])) return false;
    const buffer = objects[node[1]];
    // It can have grown since.
    return isSharedBuffer(buffer) && sharedByteLength!.call(buffer) >= node[2];
  }
  function validWasm(node: unknown[], objects: readonly unknown[], nodes: unknown[]) {
    const object = counter(node[1]) ? objects[node[1]] : undefined;
    if (node[0] === "wasm-module") return node.length === 2 && object instanceof WebAssembly.Module;
    return node.length === 3 && object instanceof WebAssembly.Memory && isSharedBuffer(object.buffer) && counter(node[2]) && validShared(nodes[node[2]], objects);
  }
  function validNumber(value: unknown) {
    return typeof value === "string" && (value === "-0" || String(Number(value)) === value);
  }
  function viewWidth(name: string) {
    if (name === "DataView" || name.endsWith("8Array") || name === "Uint8ClampedArray") return 1;
    if (name.endsWith("16Array")) return 2;
    return name.endsWith("32Array") ? 4 : 8;
  }
  function validateGraph(value: unknown, depth = 0, nodeBuffer = false): Graph {
    if (depth > 256) throw cloneError("Worker port nesting exceeds 256 levels");
    if (!value || typeof value !== "object" || !("root" in value) || !("nodes" in value) || !Array.isArray(value.nodes)) throw cloneError("Invalid worker message");
    const nodes: unknown[] = value.nodes;
    const objects: readonly unknown[] = "objects" in value && Array.isArray(value.objects) ? value.objects : [];
    const ref = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value >= 0 && value < nodes.length;
    const strings = (values: unknown[]) => values.every(value => typeof value === "string");
    const pairs = (values: unknown, stringKeys: boolean) => Array.isArray(values) && values.every(pair => Array.isArray(pair) && pair.length === 2 && (stringKeys ? typeof pair[0] === "string" : ref(pair[0])) && ref(pair[1]));
    function lengthOf(buffer: unknown) {
      if (validShared(buffer, objects)) return buffer[2];
      return validBuffer(buffer) ? binaryLength(buffer[1]) : -1;
    }
    function validView(bufferRef: unknown, offset: unknown, length: unknown, width: number) {
      if (!ref(bufferRef) || !counter(offset) || !counter(length)) return false;
      const bytes = lengthOf(nodes[bufferRef]);
      return bytes >= 0 && offset % width === 0 && length % width === 0 && offset <= bytes && length <= bytes - offset;
    }
    function validNodeBuffer(node: unknown[]) {
      return nodeBuffer && node.length === 4 && ref(node[1]) && validBuffer(nodes[node[1]]) && validView(node[1], node[2], node[3], 1);
    }
    function validViewNode(node: unknown[]) {
      return node.length === 5 && typeof node[1] === "string" && Object.hasOwn(views, node[1])
        && validView(node[2], node[3], node[4], viewWidth(node[1]));
    }
    /** The name, the message and the stack of an error. */
    function validText(node: unknown[]) {
      return strings(node.slice(1, 3)) && (node[3] === null || typeof node[3] === "string");
    }
    function valid(node: unknown): boolean {
      if (!Array.isArray(node)) return false;
      switch (node[0]) {
        case "undefined": case "null": return node.length === 1;
        case "number": return node.length === 2 && validNumber(node[1]);
        case "string": case "bigint": case "date": case "crypto-key": return node.length === 2 && typeof node[1] === "string";
        case "boolean": return node.length === 2 && typeof node[1] === "boolean";
        case "object": return pairs(node[1], true);
        case "array": return Number.isSafeInteger(node[1]) && node[1] >= 0 && node[1] <= 0xffffffff && pairs(node[2], true);
        case "map": return pairs(node[1], false);
        case "set": return Array.isArray(node[1]) && node[1].every(ref);
        case "blob": return node.length === 3 && canonicalBase64(node[1]) && typeof node[2] === "string";
        case "regexp": return strings(node.slice(1)) && node.length === 3;
        case "shared": return validShared(node, objects);
        case "wasm-module": case "wasm-memory": return validWasm(node, objects, nodes);
        case "buffer": return validBuffer(node);
        case "node-buffer": return validNodeBuffer(node);
        case "view": return validViewNode(node);
        case "error": return validText(node) && ref(node[4]);
        case "exception": return node.length === 4 && validText(node);
        case "boxed": return ref(node[1]);
        case "port": return node.length === 3 && ref(node[2]) && validPort(node[1], depth, nodeBuffer, objects);
        default: return false;
      }
    }
    if (!ref(value.root) || !nodes.every(valid)) throw cloneError("Invalid worker message graph");
    return value as Graph;
  }
  function validPort(value: unknown, depth: number, nodeBuffer: boolean, objects: readonly unknown[]) {
    if (!value || typeof value !== "object") return false;
    return "id" in value && typeof value.id === "string" && "peer" in value && (value.peer === null || typeof value.peer === "string")
      && "version" in value && counter(value.version) && "sent" in value && counter(value.sent)
      && "received" in value && counter(value.received) && "pending" in value && Array.isArray(value.pending) && value.pending.every(packet => validPending(packet, depth, nodeBuffer, objects))
      && "closing" in value && (value.closing === null || counter(value.closing))
      && "closed" in value && typeof value.closed === "boolean";
  }
  function counter(value: unknown): value is number { return typeof value === "number" && Number.isSafeInteger(value) && value >= 0; }
  function validPending(value: unknown, depth: number, nodeBuffer: boolean, objects: readonly unknown[]) {
    if (!Array.isArray(value) || value.length !== 2 || !counter(value[0])) return false;
    const graph: unknown = value[1];
    if (typeof graph !== "object" || graph === null) return false;
    const packed = (graph as { packed?: unknown }).packed;
    if (packed !== undefined && !(Array.isArray(packed) && packed.length === 2 && packed.every(counter))) return false;
    validateGraph(unpack(graph as PackedGraph, objects as Graph["objects"]), depth + 1, nodeBuffer);
    return true;
  }
  return { create };
})

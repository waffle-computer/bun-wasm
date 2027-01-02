import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { runInNewContext } from "node:vm";
import ts from "typescript-api";
import { join, resolve } from "node:path";

// Tests here start real processes or browsers. The limit only catches a hang.
setDefaultTimeout(120_000);

const root = resolve(import.meta.dir, "..");
const scratch = mkdtempSync(join(tmpdir(), "bun-wasm-websocket-controls-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
const boundaryEvidence: Record<string, unknown> = {};
afterAll(() => {
  const destination = process.env.BUN_WASM_WEBSOCKET_EVIDENCE;
  if (destination && Object.keys(boundaryEvidence).length) writeFileSync(destination, JSON.stringify(boundaryEvidence, null, 2) + "\n");
});

test("preview bundles the shared typed WebSocket factory", async () => {
  const { previewOriginShimScript } = await import("../web/preview-build");
  const source = await previewOriginShimScript();
  expect(new Bun.Transpiler({ loader: "js" }).scan(source).imports).toEqual([]);
  expect(source).toContain("Invalid WebSocket handshake");
});

test("WebSocket rejects unsupported TLS options before native connection or header access", async () => {
  const { runInNewContext } = await import("node:vm");
  const output = join(scratch, "websocket-controls.js");
  const result = Bun.spawnSync(["node", join(root, "scripts/transpile-runtime.ts"), join(root, "crates/bunwasm-runtime/src/js/websocket.ts"), output]);
  expect(result.exitCode).toBe(0);
  const factory: (internal: object) => { clientClass(connection: unknown): new(input: string, options?: object) => object } = runInNewContext(readFileSync(output, "utf8"), {
    TextEncoder, TextDecoder, EventTarget, URL, SyntaxError, Error,
  });
  const runtime = factory({ primordials: { Boolean }, web: { CloseEvent, DOMException, ErrorEvent, Event, EventTarget, MessageEvent }, require: () => ({ Buffer }), native: { hostConnect() { throw new Error("unexpected native connection"); } } });
  const Socket = runtime.clientClass(class {});
  expect(() => new Socket("wss://127.0.0.1/")).toThrow("WebSocket requires a ws:// URL without credentials or a fragment");
  const options = { tls: {}, get headers() { throw new Error("headers read too early"); } };
  expect(() => new Socket("ws://127.0.0.1/", options)).toThrow("WebSocket proxy and TLS options are not supported by this networking host");
  expect(() => new Socket("ws://127.0.0.1/", { proxy: "fixture" })).toThrow("WebSocket proxy and TLS options are not supported by this networking host");
});

const sourcePath = join(root, "crates/bunwasm-runtime/src/js/websocket.ts");

function emittedSource() {
  const output = join(scratch, "factory.js");
  const result = Bun.spawnSync(["node", join(root, "scripts/transpile-runtime.ts"), sourcePath, output]);
  expect(result.exitCode).toBe(0);
  return readFileSync(output, "utf8");
}

function field(value: unknown, key: PropertyKey): unknown {
  if (value === null || typeof value !== "object" && typeof value !== "function") throw new TypeError("Expected an object");
  return Reflect.get(value, key);
}
function call(receiver: unknown, name: PropertyKey, args: unknown[] = []): unknown {
  const method = field(receiver, name);
  if (typeof method !== "function") throw new TypeError("Expected a callable method");
  return Reflect.apply(method, receiver, args);
}

class Connection {
  closed = false;
  bufferedAmount = 0;
  onData: ((bytes: Uint8Array) => void) | null = null;
  onEnd: (() => void) | null = null;
  onError: ((error: Error) => void) | null = null;
  onClose: (() => void) | null = null;
  onDrain: (() => void) | null = null;
  write(_bytes: Uint8Array) {}
  startReading() {}
  end() {}
  destroy() {}
  peer() { return { address: "synthetic" }; }
}

function server(source: string, connection: Connection, handlers: () => object) {
  const factory: unknown = runInNewContext(source, { TextEncoder, TextDecoder, setTimeout, clearTimeout });
  if (typeof factory !== "function") throw new TypeError("Expected the factory");
  const api: unknown = Reflect.apply(factory, undefined, [{ primordials: { Boolean }, web: { CloseEvent, DOMException, ErrorEvent, Event, EventTarget, MessageEvent }, require: () => ({ Buffer }), concatBytes: (chunks: readonly Uint8Array[]) => Buffer.concat(chunks), printError(error: unknown) { throw error; } }]);
  return call(api, "serverSocket", [connection, handlers, {}, () => {}, () => 0]);
}

test("ServerWebSocket calls each event's own handler on the current handlers, and reports its failures to error", async () => {
  const trace: unknown[] = [];
  const failure = new Error("handler failure");
  const connection = new Connection();
  const handlers = {
    open(this: unknown, socket: unknown) { trace.push(["open", this === handlers, field(socket, "readyState")]); },
    message(this: unknown, _socket: unknown, data: unknown) { trace.push(["message", this === handlers, data]); throw failure; },
    ping(this: unknown, _socket: unknown, data: unknown) { trace.push(["ping", this === handlers, String(data)]); },
    pong(this: unknown, _socket: unknown, data: unknown) { trace.push(["pong", this === handlers, String(data)]); },
    drain(this: unknown) { trace.push(["drain", this === handlers]); return Promise.reject(failure); },
    error(this: unknown, _socket: unknown, error: unknown) { trace.push(["error", this === handlers, error === failure]); },
    close(this: unknown, _socket: unknown, code: number, reason: string) { trace.push(["close", this === handlers, code, reason]); },
  };
  let current: object = {};
  const active = server(emittedSource(), connection, () => current);
  // Bun.serve's reload() replaces the handlers of open sockets.
  current = handlers;
  call(active, "activate", [new Uint8Array([0x81, 0x81, 0, 0, 0, 0, 120])]);
  connection.onData?.(new Uint8Array([0x89, 0x81, 0, 0, 0, 0, 121, 0x8a, 0x81, 0, 0, 0, 0, 122]));
  connection.onDrain?.();
  await Promise.resolve();
  connection.onClose?.();
  expect(trace).toEqual([
    ["open", true, 1], ["message", true, "x"], ["error", true, true], ["ping", true, "y"], ["pong", true, "z"],
    ["drain", true], ["error", true, true], ["close", true, 1006, ""],
  ]);
});

function setField(receiver: unknown, key: PropertyKey, value: unknown) {
  if (receiver === null || typeof receiver !== "object") throw new TypeError("Expected an object");
  Reflect.set(receiver, key, value);
}

class SyntheticEvent extends Event {
  constructor(type: string, props: object = {}) {
    super(type);
    Object.assign(this, props);
  }
}

// The runtime's own conversion (web.js): a view of the caller's bytes, not a copy.
function toUint8(data: ArrayBuffer | ArrayBufferView) {
  if (data instanceof Uint8Array) return data;
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  return new Uint8Array(data);
}

function client(source: string, timers?: (() => void)[], observeRealm?: (realm: unknown) => void, errorEvent: unknown = SyntheticEvent) {
  const realm: unknown = runInNewContext(`({ factory: ${source}, numberPrototype: Number.prototype, globals: globalThis })`, {
    TextEncoder, TextDecoder, EventTarget, Event, URL, Headers, Blob, crypto, TypeError, clearTimeout,
    setTimeout: timers ? (callback: () => void) => { timers.push(callback); return 0; } : setTimeout,
    MessageEvent: SyntheticEvent, ErrorEvent: errorEvent, CloseEvent: SyntheticEvent,
  });
  observeRealm?.(realm);
  const factory = field(realm, "factory");
  if (typeof factory !== "function") throw new TypeError("Expected the factory");
  const api: unknown = Reflect.apply(factory, undefined, [{
    primordials: { Boolean },
    web: { CloseEvent: SyntheticEvent, DOMException, ErrorEvent: errorEvent, Event, EventTarget, MessageEvent: SyntheticEvent },
    require: () => ({ Buffer }),
    builtin: () => ({ createHash }),
    native: { hostConnect: () => 1 },
    concatBytes: (chunks: readonly Uint8Array[]) => Buffer.concat(chunks),
    toUint8,
  }]);
  const Socket = call(api, "clientClass", [Connection]);
  if (typeof Socket !== "function") throw new TypeError("Expected the client class");
  const socket: unknown = Reflect.construct(Socket, ["ws://127.0.0.1/"]);
  return socket;
}

async function queuedTrace(source: string) {
  const socket = client(source);
  const trace: unknown[] = [];
  const deferred = Promise.withResolvers<ArrayBuffer>();
  class PendingBlob extends Blob {
    arrayBuffer() { return deferred.promise; }
  }
  setField(socket, "_state", 1);
  setField(socket, "_peer", { state: 1, sendFrame() { trace.push("old peer"); } });
  setField(socket, "_pendingBytes", 2);
  setField(socket, "_sendQueue", [
    { bytes: new PendingBlob(["a"]), size: 1, opcode: 2 },
    { bytes: new Uint8Array([98]), size: 1, opcode: 2 },
  ]);
  const flushing = call(socket, "_flushSends");
  setField(socket, "_peer", { state: 1, sendFrame(opcode: number, bytes: Uint8Array) { trace.push([opcode, Array.from(bytes)]); } });
  deferred.resolve(new Uint8Array([97]).buffer);
  await flushing;
  trace.push(field(socket, "_pendingBytes"), field(socket, "_sending"));
  return trace;
}

test("WebSocket queue keeps byte order and reads the current peer after Blob await", async () => {
  const source = emittedSource();
  expect(await queuedTrace(source)).toEqual([[2, [97]], [2, [98]], 0, false]);
});

function maskedFrame(frame: Uint8Array) {
  const bytes = Buffer.from(frame);
  const size = bytes.readUInt8(1) & 127;
  return { opcode: bytes.readUInt8(0) & 15, payload: bytes.subarray(6, 6 + size).map((byte, i) => byte ^ bytes.readUInt8(2 + i % 4)) };
}

class HeldBlob extends Blob {
  readonly read = Promise.withResolvers<ArrayBuffer>();
  arrayBuffer() { return this.read.promise; }
  release() { this.read.resolve(new TextEncoder().encode("one").buffer); }
}

let openSource: string | undefined;

// A client past its handshake. `events` holds what the program sees, `frames` what the server would get.
// `closed` and `closeSent` resolve with the close event and the close frame, however many turns they take.
function openClient(timers?: (() => void)[]) {
  openSource ??= emittedSource();
  const socket = client(openSource, timers);
  const connection = field(socket, "_conn");
  const frames: ReturnType<typeof maskedFrame>[] = [];
  const events: unknown[] = [];
  const closed = Promise.withResolvers<void>();
  const closeSent = Promise.withResolvers<void>();
  setField(connection, "write", (bytes: Uint8Array) => {
    const frame = maskedFrame(bytes);
    frames.push(frame);
    if (frame.opcode === 8) closeSent.resolve();
  });
  function destroy() {
    if (field(connection, "closed")) return;
    setField(connection, "closed", true);
    call(connection, "onClose");
  }
  setField(connection, "destroy", destroy);
  setField(connection, "end", destroy);
  call(socket, "addEventListener", ["message", (event: Event) => events.push(["message", field(event, "data")])]);
  call(socket, "addEventListener", ["error", (event: Event) => events.push(["error", field(event, "message")])]);
  call(socket, "addEventListener", ["close", (event: Event) => {
    events.push(["close", field(event, "code"), field(event, "wasClean")]);
    closed.resolve();
  }]);
  const accept = createHash("sha1").update(`${field(socket, "_key")}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
  call(socket, "_handshake", [new TextEncoder().encode(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`)]);
  return { socket, connection, frames, events, destroy, closed: closed.promise, closeSent: closeSent.promise };
}
const closeFrame = { opcode: 8, payload: Buffer.concat([Buffer.from([4002 >> 8, 4002 & 255]), Buffer.from("bye")]) };

test("WebSocket close waits for the messages queued behind a Blob, and nothing later joins them", async () => {
  const { socket, connection, frames, events, closeSent } = openClient();
  const blob = new HeldBlob(["one"]);
  call(socket, "send", [blob]);
  call(socket, "send", ["two"]);
  call(socket, "close", [4002, "bye"]);
  call(socket, "send", ["late"]);
  expect(field(socket, "readyState")).toBe(2);
  expect(frames).toEqual([]);
  call(connection, "onData", [new Uint8Array([0x81, 1, 120])]);
  expect(events).toEqual([]);
  blob.release();
  await closeSent;
  expect(frames).toEqual([{ opcode: 2, payload: Buffer.from("one") }, { opcode: 1, payload: Buffer.from("two") }, closeFrame]);
  expect(field(socket, "_pendingBytes")).toBe(0);
  call(connection, "onClose");
});

test("WebSocket queues the bytes of every type as they are at send()", async () => {
  const bytes = () => new TextEncoder().encode("abcd");
  const views: [string, string, (bytes: Uint8Array<ArrayBuffer>) => unknown][] = [
    ["Uint8Array", "abcd", given => given],
    ["part of a Uint8Array", "bc", given => given.subarray(1, 3)],
    ["Buffer", "abcd", given => Buffer.from(given.buffer)],
    ["part of a Buffer", "bc", given => Buffer.from(given.buffer, 1, 2)],
    ["Uint16Array", "abcd", given => new Uint16Array(given.buffer)],
    ["DataView", "bc", given => new DataView(given.buffer, 1, 2)],
    ["ArrayBuffer", "abcd", given => given.buffer],
    ["Blob", "abcd", given => new Blob([given])],
  ];
  const changes: ((given: Uint8Array<ArrayBuffer>) => void)[] = [
    given => { given.fill(88); },
    given => { structuredClone(given.buffer, { transfer: [given.buffer] }); },
  ];
  for (const [name, expected, view] of views) for (const change of changes) for (const [verb, opcode] of [["send", 2], ["ping", 9], ["pong", 10]] as const) {
    const { socket, frames, destroy, closeSent } = openClient();
    const blob = new HeldBlob(["one"]);
    const given = bytes();
    call(socket, "send", [blob]);
    call(socket, verb, [view(given)]);
    call(socket, "close", [4002, "bye"]);
    change(given);
    blob.release();
    await closeSent;
    expect([name, frames]).toEqual([name, [{ opcode: 2, payload: Buffer.from("one") }, { opcode, payload: Buffer.from(expected) }, closeFrame]]);
    destroy();
  }
});

test("WebSocket terminate ends a close that waits for a Blob, and the Blob is never sent", async () => {
  for (const calls of [["close", "terminate"], ["terminate"], ["terminate", "close", "terminate"]]) {
    const { socket, frames, events, closed } = openClient();
    const blob = new HeldBlob(["one"]);
    call(socket, "send", [blob]);
    call(socket, "send", ["two"]);
    for (const name of calls) call(socket, name);
    await closed;
    expect(events).toEqual([["close", 1006, false]]);
    blob.release();
    await Bun.sleep(5);
    expect(frames).toEqual([]);
    expect(events).toHaveLength(1);
    expect(field(socket, "readyState")).toBe(3);
    expect(field(socket, "bufferedAmount")).toBe(0);
  }
});

test("WebSocket terminate does not wait for the answer to a close frame", async () => {
  const { socket, frames, events, closed } = openClient();
  call(socket, "close", [4002, "bye"]);
  call(socket, "terminate");
  await closed;
  expect(frames).toEqual([closeFrame]);
  expect(events).toEqual([["close", 1006, false]]);
});

test("WebSocket close gives a slow Blob its time and limits only the wait for the answer", async () => {
  const timers: (() => void)[] = [];
  const { socket, frames, events, closeSent } = openClient(timers);
  const blob = new HeldBlob(["one"]);
  call(socket, "send", [blob]);
  call(socket, "close", [4002, "bye"]);
  expect(timers).toEqual([]);
  blob.release();
  await closeSent;
  expect(frames).toEqual([{ opcode: 2, payload: Buffer.from("one") }, closeFrame]);
  expect(events).toEqual([]);
  expect(timers).toHaveLength(1);
  timers[0]?.();
  timers[1]?.();
  expect(events).toEqual([["close", 1006, false]]);
  expect(field(socket, "bufferedAmount")).toBe(0);
});

test("WebSocket close waits for a slow peer while queued bytes leave, and then ends one that stops or never answers", () => {
  for (const [name, queued] of [["answers nothing", [30, 20, 0, 0]], ["stops taking bytes", [30, 20, 20]], ["takes nothing", [30, 30]]] as const) {
    const timers: (() => void)[] = [];
    const { socket, connection, events } = openClient(timers);
    setField(connection, "bufferedAmount", queued[0]);
    call(socket, "close", [4002, "bye"]);
    for (const [turn, left] of queued.slice(1).entries()) {
      expect([name, timers.length, field(connection, "closed")]).toEqual([name, turn + 1, false]);
      setField(connection, "bufferedAmount", left);
      timers[turn]?.();
    }
    expect([name, field(connection, "closed")]).toEqual([name, true]);
    timers.at(-1)?.();
    expect(events).toEqual([["close", 1006, false]]);
  }
});

const ping = [0x89, 1, 65];
const pong = [0x8a, 1, 65];

test("WebSocket gives no ping or pong event and sends no answer once it is closing", () => {
  for (const blob of [null, new HeldBlob(["one"])]) {
    const { socket, connection, frames, destroy } = openClient([]);
    const seen: string[] = [];
    for (const type of ["ping", "pong"]) call(socket, "addEventListener", [type, () => seen.push(type)]);
    call(connection, "onData", [new Uint8Array(ping.concat(pong))]);
    expect(seen).toEqual(["ping", "pong"]);
    if (blob) call(socket, "send", [blob]);
    call(socket, "close", [4002, "bye"]);
    frames.length = 0;
    call(connection, "onData", [new Uint8Array(ping.concat(pong))]);
    expect(seen).toEqual(["ping", "pong"]);
    // While a Blob is read the close frame is not out yet, so the server still gets its pong.
    expect(frames.map(({ opcode }) => opcode)).toEqual(blob ? [10] : []);
    destroy();
  }
});

test("WebSocket reports one end when the peer goes away while a Blob is read, whatever the Blob does next", async () => {
  const ends: [unknown[], (connection: unknown, destroy: () => void) => void][] = [
    [["close", 1006, false], (_connection, destroy) => destroy()],
    [["close", 4002, true], connection => call(connection, "onData", [new Uint8Array([0x88, 5, 4002 >> 8, 4002 & 255, 98, 121, 101])])],
  ];
  const outcomes: ((blob: HeldBlob) => void)[] = [blob => blob.release(), blob => blob.read.reject(new Error("read failed"))];
  const cases = ends.flatMap(([expected, end]) => outcomes.flatMap(settle => [true, false].map(closing => ({ expected, end, settle, closing }))));
  for (const { expected, end, settle, closing } of cases) {
    const { socket, connection, frames, events, destroy, closed } = openClient();
    const blob = new HeldBlob(["one"]);
    call(socket, "send", [blob]);
    call(socket, "send", ["two"]);
    if (closing) call(socket, "close", [4002, "bye"]);
    end(connection, destroy);
    settle(blob);
    await closed;
    // Time for a second event, which must not come.
    await Bun.sleep(5);
    expect(events).toEqual([expected]);
    expect(frames.filter(({ opcode }) => opcode !== 8)).toEqual([]);
    expect(field(socket, "bufferedAmount")).toBe(0);
  }
});

test("WebSocket fails once when a Blob cannot be read", async () => {
  for (const closing of [true, false]) {
    const { socket, frames, events, closed } = openClient();
    const blob = new HeldBlob(["one"]);
    call(socket, "send", [blob]);
    call(socket, "send", ["two"]);
    if (closing) call(socket, "close", [4002, "bye"]);
    blob.read.reject(new Error("read failed"));
    await closed;
    // Time for a second event, which must not come.
    await Bun.sleep(5);
    expect(frames).toEqual([]);
    expect(events).toEqual([["error", "read failed"], ["close", 1006, false]]);
    expect(field(socket, "bufferedAmount")).toBe(0);
  }
});

test("ServerWebSocket cork passes the socket as argument and receiver and returns the callback's result", () => {
  let socket: unknown;
  const active = server(emittedSource(), new Connection(), () => ({ open(opened: unknown) { socket = opened; } }));
  call(active, "activate", [new Uint8Array()]);
  const seen: unknown[] = [];
  expect(call(socket, "cork", [function(this: unknown, corked: unknown) { seen.push(this, corked); return 42; }])).toBe(42);
  expect(seen).toHaveLength(2);
  for (const value of seen) expect(value).toBe(socket);
});

test("WebSocket deferred callbacks read current connection and peer rather than cached state", () => {
  const timers: (() => void)[] = [];
  const socket = client(emittedSource(), timers);
  const connection = field(socket, "_conn");
  const trace: string[] = [];
  setField(socket, "_conn", { destroy() { trace.push("current connection"); } });
  call(connection, "onEnd");
  expect(trace).toEqual(["current connection"]);
  setField(socket, "_conn", undefined);
  expect(() => call(connection, "onEnd")).toThrow(TypeError);
  setField(socket, "_peer", { terminate() { trace.push("old peer"); } });
  call(socket, "_abort");
  setField(socket, "_peer", { terminate() { trace.push("current peer"); } });
  expect(timers).toHaveLength(1);
  timers[0]?.();
  expect(trace).toEqual(["current connection", "current peer"]);
});

test("WebSocket state checks reject missing peer and handshake input rather than dropping work", () => {
  const socket = client(emittedSource());
  setField(socket, "_state", 1);
  expect(() => call(socket, "send", [new Uint8Array([1])])).toThrow(TypeError);
  setField(socket, "_head", null);
  expect(() => call(socket, "_handshake", [new Uint8Array([1])])).toThrow(TypeError);
});

test("WebSocket fails a rejected or malformed handshake response with 1006", () => {
  const source = emittedSource();
  for (const response of ["HTTP/1.1 404 Not Found\r\n\r\n", "HTTP/1.1 101 Switching Protocols\r\nBad Name: x\r\n\r\n"]) {
    const socket = client(source);
    const events: unknown[] = [];
    for (const type of ["open", "error", "close"]) call(socket, "addEventListener", [type, (event: Event) => events.push([type, field(event, "code") ?? field(event, "message")])]);
    call(socket, "_handshake", [new TextEncoder().encode(response)]);
    expect(events).toEqual([["error", "Invalid WebSocket handshake"], ["close", 1006]]);
    expect(field(socket, "readyState")).toBe(3);
  }
});

test("WebSocket retains only the three explicit dynamic-boundary assertion exceptions", () => {
  const source = readFileSync(sourcePath, "utf8");
  const parsed = ts.createSourceFile(sourcePath, source, ts.ScriptTarget.Latest, true);
  const remaining: string[] = [];
  function visit(node: ts.Node) {
    if (ts.isAsExpression(node) || ts.isTypeAssertionExpression(node) || ts.isNonNullExpression(node)) remaining.push(node.getText(parsed));
    ts.forEachChild(node, visit);
  }
  visit(parsed);
  expect(remaining).toEqual([
    "err as { code?: number }",
    'handlers().error as NonNullable<BunWasm.WebSocketHandlers["error"]>',
    "err as { message?: unknown }",
  ]);
});

type BoundaryOutcome = { kind: "returned" } | { kind: "thrown"; value: unknown };
function boundaryOutcome(action: () => unknown): BoundaryOutcome {
  try { action(); return { kind: "returned" }; }
  catch (value) { return { kind: "thrown", value }; }
}

function handlerBoundary(source: string, first: () => unknown, second: () => unknown) {
  const trace: unknown[] = [];
  const connection = new Connection();
  const failure = new Error("callback input");
  const providers = [
    { get error() { trace.push("first.error"); return first(); } },
    { get error() { trace.push("second.error"); return second(); } },
  ];
  let reads = 0;
  const active = server(source, connection, () => { trace.push("provider"); return providers[Math.min(reads++, 1)] ?? {}; });
  call(active, "activate", [new Uint8Array()]);
  trace.length = 0;
  reads = 0;
  const result = boundaryOutcome(() => call(connection, "onError", [failure]));
  return { trace, result, secondProvider: providers[1], failure };
}

test("WebSocket boundary error callback preserves both lookups, second receiver and getter failures", () => {
  const source = emittedSource();
  const calls: { receiver: unknown; input: unknown }[] = [];
  function callback(this: unknown, _socket: unknown, error: unknown) { calls.push({ receiver: this, input: error }); }
  Object.defineProperty(callback, "call", { get() { throw new Error("must not read callback.call"); } });
  const called = handlerBoundary(source, () => callback, () => callback);
  expect(called.trace).toEqual(["provider", "first.error", "provider", "second.error"]);
  expect(called.result.kind).toBe("returned");
  expect(calls).toHaveLength(1);
  expect(calls[0]?.receiver).toBe(called.secondProvider);
  expect(calls[0]?.input).toBe(called.failure);
  const sentinel = new Error("second error getter threw");
  const failed = handlerBoundary(source, () => callback, () => { throw sentinel; });
  expect(failed.trace).toEqual(called.trace);
  expect(failed.result).toEqual({ kind: "thrown", value: sentinel });
  expect(thrownValue(failed.result)).toBe(sentinel);
  const absent = handlerBoundary(source, () => callback, () => undefined);
  expect(absent.trace).toEqual(called.trace);
  expect(absent.result.kind).toBe("thrown");
  if (absent.result.kind !== "thrown") throw new Error("Expected the original missing-handler failure");
  expect(field(absent.result.value, "name")).toBe("TypeError");
  boundaryEvidence.handler = { reads: absent.trace, missingSecond: { name: field(absent.result.value, "name"), message: field(absent.result.value, "message") }, getterThrowPreserved: failed.result.kind === "thrown" && failed.result.value === sentinel };
});

function thrownValue(outcome: BoundaryOutcome): unknown {
  if (outcome.kind !== "thrown") throw new Error("Expected a thrown value");
  return outcome.value;
}

function frameFailure(source: string, failure: unknown) {
  const writes: number[][] = [];
  const trace: string[] = [];
  class FailureConnection extends Connection {
    write(bytes: Uint8Array) { writes.push(Array.from(bytes)); trace.push("write"); }
    end() { trace.push("end"); }
  }
  const connection = new FailureConnection();
  const active = server(source, connection, () => ({ message() { throw failure; } }));
  const result = boundaryOutcome(() => call(active, "activate", [new Uint8Array([0x81, 0x81, 0, 0, 0, 0, 120])]));
  return { trace, writes, result };
}

test("WebSocket boundary caught code retains truthy strings and repeated coercions", () => {
  const source = emittedSource();
  const stringCode = frameFailure(source, { code: "1005" });
  expect(stringCode.result.kind).toBe("returned");
  expect(stringCode.writes).toEqual([[0x88, 2, 3, 237]]);
  const trace: string[] = [];
  const code = { valueOf() { trace.push("coerce"); return 1009; } };
  const objectCode = frameFailure(source, { get code() { trace.push("get code"); return code; } });
  expect(objectCode.result.kind).toBe("returned");
  expect(objectCode.writes).toEqual([[0x88, 2, 3, 241]]);
  expect(trace).toEqual(["get code", "coerce", "coerce", "coerce", "coerce"]);
  boundaryEvidence.code = { string1005: stringCode, object1009: { trace, writes: objectCode.writes, result: objectCode.result.kind } };
});

test("WebSocket boundary caught code propagates nullish and getter errors without writing", () => {
  const source = emittedSource();
  const sentinel = new Error("code getter threw");
  const getter = frameFailure(source, { get code() { throw sentinel; } });
  expect(getter.result).toEqual({ kind: "thrown", value: sentinel });
  expect(thrownValue(getter.result)).toBe(sentinel);
  expect(getter.writes).toEqual([]);
  expect(getter.trace).toEqual([]);
  const nullish: unknown[] = [null, undefined];
  for (const failure of nullish) {
    const observed = frameFailure(source, failure);
    expect(observed.result.kind).toBe("thrown");
    expect(field(thrownValue(observed.result), "name")).toBe("TypeError");
    expect(observed.trace).toEqual([]);
    expect(observed.writes).toEqual([]);
  }
  for (const failure of [0, false, "primitive", 1n, Symbol("primitive")]) {
    const observed = frameFailure(source, failure);
    expect(observed.result.kind).toBe("returned");
    expect(observed.writes).toEqual([[0x88, 2, 3, 234]]);
  }
  boundaryEvidence.codeFailures = { nullishThrowBeforeWrites: true, exactGetterErrorPreserved: true, primitivesWithoutCode: 1002 };
});

function clientFailure(source: string, makeError: (trace: unknown[], socket: unknown) => unknown, observeRealm?: (realm: unknown) => void, errorEvent: unknown = SyntheticEvent) {
  const socket = client(source, undefined, observeRealm, errorEvent);
  const trace: unknown[] = [];
  const events: unknown[] = [];
  setField(socket, "_conn", { destroy() { trace.push(["destroy", field(socket, "_state")]); } });
  setField(socket, "dispatchEvent", (event: unknown) => { events.push(event); trace.push(["event", field(event, "type")]); return true; });
  const error = makeError(trace, socket);
  const result = boundaryOutcome(() => call(socket, "_fail", [error]));
  return { trace, events, result, error, socket };
}

test("WebSocket boundary caught message reads after closed state and destroy before native conversion", () => {
  const source = emittedSource();
  const rawMessage = { custom: "truthy non-string message" };
  const object = clientFailure(source, (trace, socket) => ({ get message() { trace.push(["get message", field(socket, "_state")]); return rawMessage; } }));
  expect(object.result.kind).toBe("returned");
  expect(object.trace).toEqual([["destroy", 3], ["get message", 3], ["event", "error"], ["event", "close"]]);
  const expected: unknown = Reflect.construct(ErrorEvent, ["error", { message: rawMessage }]);
  expect(field(object.events[0], "message")).toBe(field(expected, "message"));
  expect(field(object.events[0], "error")).toBe(object.error);
  const sentinel = new Error("message getter threw");
  const getter = clientFailure(source, trace => ({ get message() { trace.push("get message"); throw sentinel; } }));
  expect(getter.result).toEqual({ kind: "thrown", value: sentinel });
  expect(thrownValue(getter.result)).toBe(sentinel);
  expect(getter.trace).toEqual([["destroy", 3], "get message"]);
  expect(getter.events).toEqual([]);
  for (const failure of [null, undefined]) {
    const observed = clientFailure(source, () => failure);
    expect(observed.result.kind).toBe("thrown");
    expect(field(thrownValue(observed.result), "name")).toBe("TypeError");
    expect(observed.trace).toEqual([["destroy", 3]]);
    expect(observed.events).toEqual([]);
  }
  boundaryEvidence.message = { nativeMessageConversion: true, trace: object.trace, getterThrowTrace: getter.trace, nullish: "closed/destroy then TypeError; no events" };
});

test("WebSocket boundary primitive message getter keeps its original primitive receiver", () => {
  const source = emittedSource();
  const receivers: unknown[] = [];
  const sentinel = new Error("primitive getter threw");
  const observed = clientFailure(source, () => 7, realm => {
    const prototype = field(realm, "numberPrototype");
    if (prototype === null || typeof prototype !== "object") throw new TypeError("Expected the VM number prototype");
    Object.defineProperty(prototype, "message", { get(this: unknown) { receivers.push(this); throw sentinel; } });
  });
  expect(receivers).toEqual([7]);
  expect(observed.trace).toEqual([["destroy", 3]]);
  expect(observed.result).toEqual({ kind: "thrown", value: sentinel });
  expect(thrownValue(observed.result)).toBe(sentinel);
  expect(observed.events).toEqual([]);
  boundaryEvidence.primitiveMessage = { receivers, trace: observed.trace, exactGetterErrorPreserved: observed.result.kind === "thrown" && observed.result.value === sentinel };
});

function runtimeErrorEvent(): unknown {
  const path = join(root, "crates/bunwasm-runtime/src/js/web.js");
  const parsed = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  let source: string | undefined;
  function visit(node: ts.Node) {
    if (ts.isClassDeclaration(node) && node.name?.text === "ErrorEvent") source = node.getText(parsed);
    ts.forEachChild(node, visit);
  }
  visit(parsed);
  if (source === undefined) throw new Error("Missing runtime ErrorEvent implementation");
  return runInNewContext(`(${source})`, { Event });
}

test("WebSocket failure matches native Bun ErrorEvent message conversion", () => {
  const source = emittedSource();
  const RuntimeErrorEvent = runtimeErrorEvent();
  for (const message of [undefined, null, false, 0, "", 1009n, { toString() { return "converted message"; } }]) {
    const expected: unknown = Reflect.construct(ErrorEvent, ["error", { message }]);
    const observed = clientFailure(source, trace => ({ get message() { trace.push("message"); return message; } }), undefined, RuntimeErrorEvent);
    expect(observed.result.kind).toBe("returned");
    expect(field(observed.events[0], "message")).toBe(field(expected, "message"));
    expect(field(observed.events[0], "error")).toBe(observed.error);
    expect(observed.trace).toEqual([["destroy", 3], "message", ["event", "error"], ["event", "close"]]);
  }
  const message = Symbol("message");
  const expected = boundaryOutcome(() => Reflect.construct(ErrorEvent, ["error", { message }]));
  const observed = clientFailure(source, () => ({ message }), undefined, RuntimeErrorEvent);
  expect(field(thrownValue(observed.result), "name")).toBe(field(thrownValue(expected), "name"));
  expect(observed.trace).toEqual([["destroy", 3]]);
  expect(observed.events).toEqual([]);
});

test("WebSocket boundary falsy getter throws escape by identity at all three boundaries", () => {
  const source = emittedSource();
  for (const sentinel of [0, false, "", null, undefined, 0n]) checkFalsyBoundary(source, sentinel);
});

function checkFalsyBoundary(source: string, sentinel: unknown) {
  const callback = handlerBoundary(source, () => () => {}, () => { throw sentinel; });
  expect(thrownValue(callback.result)).toBe(sentinel);
  expect(callback.trace).toEqual(["provider", "first.error", "provider", "second.error"]);
  const code = frameFailure(source, { get code() { throw sentinel; } });
  expect(thrownValue(code.result)).toBe(sentinel);
  expect(code.trace).toEqual([]);
  const message = clientFailure(source, trace => ({ get message() { trace.push("message"); throw sentinel; } }));
  expect(thrownValue(message.result)).toBe(sentinel);
  expect(message.trace).toEqual([["destroy", 3], "message"]);
  expect(message.events).toEqual([]);
}

test("WebSocket boundary code lookup is once but each numeric operation coerces separately", () => {
  const trace: string[] = [];
  const values = [1009, 1009, 1024, 255];
  const code = { [Symbol.toPrimitive](hint: string) { trace.push(hint); return values.shift(); } };
  const observed = frameFailure(emittedSource(), { get code() { trace.push("code"); return code; } });
  expect(observed.result.kind).toBe("returned");
  expect(trace).toEqual(["code", "number", "number", "number", "number"]);
  expect(observed.writes).toEqual([[0x88, 2, 4, 255]]);
  expect(observed.trace).toEqual(["write", "end"]);
});

test("WebSocket boundary BigInt code passes comparisons then fails mixed bitwise conversion", () => {
  const source = emittedSource();
  for (const code of [1009n, { [Symbol.toPrimitive]() { return 1009n; } }]) {
    const observed = frameFailure(source, { code });
    expect(field(thrownValue(observed.result), "name")).toBe("TypeError");
    expect(observed.trace).toEqual([]);
    expect(observed.writes).toEqual([]);
  }
});

test("WebSocket boundary raw caught code is forwarded unchanged to the close callback", () => {
  const trace: unknown[] = [];
  const rawCode = { valueOf() { trace.push("coerce"); return 1009; } };
  const failure = { get code() { trace.push("code"); return rawCode; } };
  const connection = new Connection();
  connection.write = () => { trace.push("write"); };
  connection.end = () => { trace.push("end"); };
  const active = server(emittedSource(), connection, () => ({
    message() { throw failure; },
    close(_socket: unknown, code: unknown) { trace.push("close"); expect(code).toBe(rawCode); },
  }));
  call(active, "activate", [new Uint8Array([0x81, 0x81, 0, 0, 0, 0, 120])]);
  connection.onClose?.();
  expect(trace).toEqual(["code", "coerce", "coerce", "coerce", "coerce", "write", "end", "close"]);
});

function coercingMessage(trace: unknown[]) {
  return { [Symbol.toPrimitive](hint: string) { trace.push(hint); return "converted"; } };
}

test("WebSocket message coercion runs once with Bun's string hint after the getter", () => {
  const nativeTrace: string[] = [];
  const nativeMessage = coercingMessage(nativeTrace);
  const expected: unknown = Reflect.construct(ErrorEvent, ["error", { message: nativeMessage }]);
  expect(nativeTrace).toEqual(["string"]);
  const observed = clientFailure(emittedSource(), trace => ({
    get message() {
      trace.push("message");
      return coercingMessage(trace);
    },
  }), undefined, runtimeErrorEvent());
  expect(observed.result.kind).toBe("returned");
  expect(field(observed.events[0], "message")).toBe(field(expected, "message"));
  expect(observed.trace).toEqual([["destroy", 3], "message", "string", ["event", "error"], ["event", "close"]]);
});

function checkMessageCoercionThrow(source: string, sentinel: unknown) {
  const message = { [Symbol.toPrimitive]() { throw sentinel; } };
  const expected = boundaryOutcome(() => Reflect.construct(ErrorEvent, ["error", { message }]));
  const observed = clientFailure(source, trace => ({ get message() { trace.push("message"); return message; } }), undefined, runtimeErrorEvent());
  expect(thrownValue(expected)).toBe(sentinel);
  expect(thrownValue(observed.result)).toBe(sentinel);
  expect(observed.trace).toEqual([["destroy", 3], "message"]);
  expect(observed.events).toEqual([]);
}

test("WebSocket message coercion preserves Bun's falsy thrown-value identity", () => {
  const source = emittedSource();
  for (const sentinel of [0, false, "", null, undefined, 0n]) checkMessageCoercionThrow(source, sentinel);
});

test("WebSocket errors are the runtime's events, whatever the program puts over ErrorEvent", () => {
  const order: string[] = [];
  const RuntimeErrorEvent = runtimeErrorEvent();
  const observed = clientFailure(emittedSource(), () => ({
    get message() { order.push("message"); return coercingMessage(order); },
  }), realm => {
    const globals = field(realm, "globals");
    if (globals === null || typeof globals !== "object") throw new TypeError("Expected the VM globals");
    Object.defineProperty(globals, "ErrorEvent", { get() { order.push("constructor"); return RuntimeErrorEvent; } });
  }, RuntimeErrorEvent);
  expect(observed.result.kind).toBe("returned");
  expect(order).toEqual(["message", "string"]);
});

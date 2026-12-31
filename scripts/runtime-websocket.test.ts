import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { runInNewContext } from "node:vm";
import ts from "typescript-api";
import { runtimeSyntax, withoutPrimordials } from "./runtime-syntax";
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
  const { previewWebsocketScript } = await import("../web/preview-build");
  const source = await previewWebsocketScript();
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
  const runtime = factory({ primordials: { Boolean }, require: () => ({ Buffer }), native: { hostConnect() { throw new Error("unexpected native connection"); } } });
  const Socket = runtime.clientClass(class {});
  expect(() => new Socket("wss://127.0.0.1/")).toThrow("WebSocket requires a ws:// URL without credentials or a fragment");
  const options = { tls: {}, get headers() { throw new Error("headers read too early"); } };
  expect(() => new Socket("ws://127.0.0.1/", options)).toThrow("WebSocket proxy and TLS options are not supported by this networking host");
  expect(() => new Socket("ws://127.0.0.1/", { proxy: "fixture" })).toThrow("WebSocket proxy and TLS options are not supported by this networking host");
});

// Updated when close() without a code began sending no status, and when a malformed handshake header began failing the
// handshake (docs/bun-patches/typed-websocket-byte-stream-adapter.md). Updated for the lint-only `void` on the error
// handler's result. Updated when close() began waiting for queued sends, terminate() began
// ending that wait and cork() began passing its socket.
const originalHash = "368c1dd375f8e2de5c2f8704f30c91d469cb6bc1186dda27843e35f0e0920374";
const sourcePath = join(root, "crates/bunwasm-runtime/src/js/websocket.ts");

function emittedSource() {
  const output = join(scratch, "factory.js");
  const result = Bun.spawnSync(["node", join(root, "scripts/transpile-runtime.ts"), sourcePath, output]);
  expect(result.exitCode).toBe(0);
  return readFileSync(output, "utf8");
}

const dispatch = `const callHandler = (invocation) => {
  const current = handlers();
  switch (invocation[0]) {
    case "open": return current.open?.(socket);
    case "message": return current.message?.(socket, invocation[1]);
    case "ping": return current.ping?.(socket, invocation[1]);
    case "pong": return current.pong?.(socket, invocation[1]);
    case "error": return current.error?.(socket, invocation[1]);
    case "close": return current.close?.(socket, invocation[1], invocation[2]);
    case "drain": return current.drain?.(socket);
  }
  const unhandled = invocation;
  return unhandled;
};`;
const invoke = `const invoke = (...invocation) => {
  try {
    const result = callHandler(invocation);
    if (result && typeof result.then === "function") result.catch((err) => invokeError(err));
  } catch (err) { invokeError(err); }
};`;
const originalInvoke = `const invoke = (name, ...args) => {
  try {
    const result = handlers()[name]?.(socket, ...args);
    if (result && typeof result.then === "function") result.catch((err) => invokeError(err));
  } catch (err) { invokeError(err); }
};`;

const presentState = `function present(value) {
  if (value === null || value === undefined) throw new TypeError("Missing WebSocket state");
  return value;
}`;
const sendQueued = `_sendQueued(item, bytes) {
  this._sendQueue.shift();
  this._pendingBytes -= item.size;
  const peer = present(this._peer);
  if (peer.state === 1) peer.sendFrame(item.opcode, bytes);
}`;

function originalStateSyntax(text: string) {
  const parsed = ts.createSourceFile("factory.js", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const edits: { start: number; end: number; replacement: string }[] = [];
  const calls: string[] = [];
  function replace(node: ts.Node, replacement: string) {
    edits.push({ start: node.getStart(parsed), end: node.end, replacement });
  }
  function visit(node: ts.Node) {
    if (ts.isFunctionDeclaration(node) && node.name?.text === "present") {
      expect(runtimeSyntax(node.getText(parsed))).toBe(runtimeSyntax(presentState));
      replace(node, "");
      return;
    }
    if (ts.isMethodDeclaration(node) && node.name.getText(parsed) === "_sendQueued") {
      expect(runtimeSyntax(node.getText(parsed))).toBe(runtimeSyntax(sendQueued));
      replace(node, "");
      return;
    }
    if (ts.isCallExpression(node)) inspectCall(node);
    ts.forEachChild(node, visit);
  }
  function argument(node: ts.CallExpression) {
    const value = node.arguments[0];
    if (!value || node.arguments.length !== 1) throw new Error("Expected one state argument");
    return value.getText(parsed);
  }
  function inspectCall(node: ts.CallExpression) {
    const name = node.expression.getText(parsed);
    if (name === "present") {
      const value = argument(node);
      calls.push(value);
      replace(node, `(${value})`);
    }
    if (name === "clearTimeout") {
      expect(runtimeSyntax(argument(node))).toBe(runtimeSyntax("this.closeTimer ?? undefined"));
      replace(node, "clearTimeout(this.closeTimer)");
    }
    if (name === "this._sendQueued") replace(node, "this._sendQueue.shift(); this._pendingBytes -= item.size; if (this._peer.state === 1) this._peer.sendFrame(item.opcode, bytes)");
  }
  visit(parsed);
  expect(calls).toEqual(["this._conn", "this._head", "this._key", "this._conn", "this._peer", "this._sendQueue[0]", "this._peer", "this._peer"]);
  expect(edits).toHaveLength(12);
  edits.sort((left, right) => right.start - left.start);
  for (const edit of edits) text = text.slice(0, edit.start) + edit.replacement + text.slice(edit.end);
  return text;
}

const failureMessage = `_fail(err, code = 1006) {
  if (this._state === 3) return;
  this._state = 3;
  this._conn?.destroy();
  const message = (err).message;
  event(this, "error", { error: err, get message() { return message === undefined ? "" : \`\${message}\`; } });
  event(this, "close", { code, reason: "", wasClean: false });
}`;
const originalFailureMessage = `_fail(err, code = 1006) {
  if (this._state === 3) return;
  this._state = 3;
  this._conn?.destroy();
  event(this, "error", { error: err, message: (err).message });
  event(this, "close", { code, reason: "", wasClean: false });
}`;

function originalSyntax(text: string) {
  text = originalStateSyntax(withoutPrimordials(text));
  const parsed = ts.createSourceFile("factory.js", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const edits: { start: number; end: number; replacement: string }[] = [];
  function visit(node: ts.Node) {
    if (ts.isMethodDeclaration(node) && node.name.getText(parsed) === "_fail") {
      expect(runtimeSyntax(node.getText(parsed))).toBe(runtimeSyntax(failureMessage));
      edits.push({ start: node.getStart(parsed), end: node.end, replacement: originalFailureMessage });
      return;
    }
    if (ts.isVariableStatement(node)) inspectDeclaration(node);
    ts.forEachChild(node, visit);
  }
  function inspectDeclaration(node: ts.VariableStatement) {
    const name = node.declarationList.declarations[0]?.name.getText(parsed);
    if (name !== "callHandler" && name !== "invoke") return;
    expect(runtimeSyntax(node.getText(parsed))).toBe(runtimeSyntax(name === "callHandler" ? dispatch : invoke));
    edits.push({ start: node.getStart(parsed), end: node.end, replacement: name === "callHandler" ? "" : originalInvoke });
  }
  visit(parsed);
  expect(edits).toHaveLength(3);
  edits.sort((left, right) => right.start - left.start);
  for (const edit of edits) text = text.slice(0, edit.start) + edit.replacement + text.slice(edit.end);
  return createHash("sha256").update(runtimeSyntax(text)).digest("hex");
}

test("WebSocket syntax differs only by checked dispatch, state checks and native message conversion", () => {
  expect(originalSyntax(emittedSource())).toBe(originalHash);
});

test("WebSocket syntax proof rejects a wrong handler or reordered failure", () => {
  const emitted = emittedSource();
  expect(() => originalSyntax(emitted.replace('current.pong?.(socket, invocation[1])', 'current.ping?.(socket, invocation[1])'))).toThrow();
  expect(() => originalSyntax(emitted.replace('this._state = 3;', 'this._state = 2;'))).toThrow();
  expect(() => originalSyntax(emitted.replace('value === null || value === undefined', 'value === null'))).toThrow();
  expect(() => originalSyntax(emitted.replace('message === undefined ? "" : `${message}`', 'String(message)'))).toThrow();
});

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
  const api: unknown = Reflect.apply(factory, undefined, [{ primordials: { Boolean }, require: () => ({ Buffer }), concatBytes: (chunks: readonly Uint8Array[]) => Buffer.concat(chunks), printError(error: unknown) { throw error; } }]);
  return call(api, "serverSocket", [connection, handlers, {}, () => {}, () => 0]);
}

async function dispatchTrace(source: string) {
  const trace: unknown[] = [];
  const failure = new Error("synthetic callback failure");
  const connection = new Connection();
  let expectedReceiver: object = {};
  const handlers = {
    open(socket: unknown) { trace.push(["open", this === expectedReceiver, field(socket, "readyState")]); },
    message(_socket: unknown, data: unknown) { trace.push(["message", this === expectedReceiver, data]); throw failure; },
    drain(_socket: unknown) { trace.push(["drain", this === expectedReceiver]); return Promise.reject(failure); },
    error(_socket: unknown, error: unknown) { trace.push(["error", this === expectedReceiver, error === failure]); },
    close(_socket: unknown, code: number, reason: string) { trace.push(["close", this === expectedReceiver, code, reason]); },
  };
  const observed = new Proxy(handlers, { get(target, name, receiver) { trace.push(["get", String(name)]); return Reflect.get(target, name, receiver); } });
  expectedReceiver = observed;
  const active = server(source, connection, () => { trace.push("provider"); return observed; });
  call(active, "activate", [new Uint8Array([0x81, 0x81, 0, 0, 0, 0, 120])]);
  connection.onDrain?.();
  await Promise.resolve();
  connection.onClose?.();
  return trace;
}

test("WebSocket synthetic dispatch preserves provider reads, receiver, arguments and failures", async () => {
  const before = readFileSync(join(root, "crates/bunwasm-runtime/src/js/websocket.ts"), "utf8");
  const emitted = emittedSource();
  expect(originalSyntax(emitted)).toBe(originalHash);
  const original = originalStateSyntax(emitted).replace(/const callHandler = [\s\S]*?(?=    const invokeError)/, originalInvoke + "\n");
  const expected = await dispatchTrace(original);
  expect(await dispatchTrace(emitted)).toEqual(expected);
  expect(expected).toContainEqual(["message", true, "x"]);
  expect(expected).toContainEqual(["error", true, true]);
  expect(before).toContain("const unhandled: never = invocation");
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
  expect(await queuedTrace(source)).toEqual(await queuedTrace(originalStateSyntax(source)));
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

test("WebSocket fails a complete handshake response with a malformed header instead of staying connecting", () => {
  const socket = client(emittedSource());
  const events: unknown[] = [];
  for (const type of ["open", "error", "close"]) call(socket, "addEventListener", [type, (event: Event) => events.push([type, field(event, "code") ?? field(event, "message")])]);
  call(socket, "_handshake", [new TextEncoder().encode("HTTP/1.1 101 Switching Protocols\r\nBad Name: x\r\n\r\n")]);
  expect(events).toEqual([["error", "Invalid WebSocket handshake"], ["close", 1002]]);
  expect(field(socket, "readyState")).toBe(3);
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

test("WebSocket message coercion follows the ErrorEvent constructor lookup", () => {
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
  expect(order).toEqual(["message", "constructor", "string"]);
});

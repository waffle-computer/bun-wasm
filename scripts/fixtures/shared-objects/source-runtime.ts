import { readFileSync } from "node:fs";
import { inspect } from "node:util";
import { runInThisContext } from "node:vm";
import type { ObjectLink, SharedObjects } from "../../../web/src/shared-objects/program";
import type { Channel, Codec, CodecHooks, Graph } from "./runtime-types";
import type { ImmediateQueue } from "../../../crates/bunwasm-runtime/src/js/immediate_queue-types";

export interface SourcePort extends EventTarget {
  on(event: string, listener: (value: unknown) => void): void;
  once(event: string, listener: (value: unknown) => void): void;
  postMessage(value: unknown, transfer?: readonly unknown[]): void;
  close(): void;
  ref(): void;
  unref(): void;
  hasRef(): boolean;
}
interface PortsRuntime {
  MessagePort: { new(...args: never[]): SourcePort };
  MessageChannel: new() => { port1: SourcePort; port2: SourcePort };
  receiveMessageOnPort(port: SourcePort): { message: unknown } | undefined;
  initialize(): void;
  getEnvironmentData(key: unknown): unknown;
  Worker: new(filename: string, options: object) => unknown;
  BroadcastChannel: new(name: string) => { onmessage: ((event: MessageEvent) => unknown) | null; postMessage(value: unknown): void; close(): void; ref(): unknown; unref(): unknown };
  parentPort: SourcePort;
  workerData: SourcePort;
  __fixtureShutdown(): void;
  __fixtureChild(channel: Channel, graph: Graph, id?: number): void;
  /** Port ids the root's broker still has a record for. */
  __fixtureOwners(): string[];
  /** Port ids that messages wait for there. */
  __fixtureWaiting(): string[];
  /** The ports that this program has itself. */
  __fixturePorts(): string[];
}
const native = {
  procAdopt: () => 0,
  utf8Decode: (bytes: Uint8Array) => Buffer.from(bytes).toString("utf8"),
  base64Encode: (bytes: Uint8Array) => Buffer.from(bytes).toString("base64"),
  base64Decode: (value: string) => new Uint8Array(Buffer.from(value, "base64")),
  transferArrayBuffers: (buffers: ArrayBuffer[]) => structuredClone(undefined, { transfer: buffers }),
};
function factory(name: string, overlay?: (source: string) => string, extension = "ts", bindings?: Record<string, unknown>) {
  const path = new URL(`../../../crates/bunwasm-runtime/src/js/${name}.${extension}`, import.meta.url);
  const input = readFileSync(path, "utf8");
  const source = (overlay ? overlay(input) : input).trim().replace(/;$/, "");
  const expression = bindings ? `(function(${Object.keys(bindings).join(",")}) { return (\n${source}\n); })` : source;
  const emitted = new Bun.Transpiler({ loader: "ts" }).transformSync(`globalThis.__sharedFixture = ${expression}`);
  const evaluate: unknown = runInThisContext(emitted);
  if (typeof evaluate !== "function") throw new Error(`Missing ${name} evaluator`);
  const value: unknown = bindings ? Reflect.apply(evaluate, undefined, Object.values(bindings)) : evaluate;
  if (typeof value !== "function") throw new Error(`Missing ${name} factory`);
  return value;
}
/** Real web and events factories share the test's realm without replacing host globals. */
function sourceWeb() {
  const globals: Record<string, unknown> = {};
  const internal = {
    primordials: { Boolean },
    native: { ...native, utf8Encode: (value: string) => new TextEncoder().encode(value),
      timeOrigin: () => performance.timeOrigin, now: () => performance.now(), platformInfo: { version: Bun.version, arch: process.arch } },
    nextTick: (callback: () => void) => queueMicrotask(callback),
    web: { Event, EventTarget, AbortController, AbortSignal },
    require(name: string): unknown {
      if (name === "text_decoder") return TextDecoder;
      if (name === "web_brand") return factory(name);
      if (name === "url_search_params") return factory(name)(internal);
      if (name === "url_pairs" || name === "url_errors") return factory(name)();
      if (name === "object_urls") return factory(name)({ ...internal, web: { Blob: globals.Blob, File: globals.File } });
      if (name === "inspect") return { nodeInspect: inspect };
      if (name === "streams" || name === "body_streams") return {};
      throw new Error(`Unexpected web module ${name}`);
    },
  };
  factory("web", undefined, "js")(internal)((name: string, value: unknown) => { globals[name] = value; }, () => {});
  const events = factory("events", undefined, "ts", globals)(internal);
  return { internal, events, globals };
}
/** What the codec asks its runtime for. */
function codecModule(name: string): unknown {
  if (name === "process") return { env: {} };
  if (name === "message_lines") return factory(name)();
  if (name === "structured_clone") return factory(name)({ primordials: { Boolean }, web: globalThis, native });
  throw new Error(`Unexpected module ${name}`);
}
export function sourceCodec(copyShared?: SharedObjects["copy"], hooks: Partial<CodecHooks> = {}): Codec {
  return factory("worker_codec")({ primordials: { Boolean }, web: globalThis, native, require: codecModule }).create({
    isPort: () => false,
    prepare() { throw new Error("Unexpected port transfer"); },
    restore() { throw new Error("Unexpected port restore"); },
    activate() {},
    copyShared, ...hooks,
  });
}
export function sourceV8(sharedObjects: SharedObjects): { serialize(value: unknown): Uint8Array; deserialize(value: Uint8Array): unknown } {
  const internal = { primordials: { Boolean }, web: globalThis, native, sharedObjects, require(name: string) {
    if (name === "buffer") return { Buffer };
    if (name === "worker_codec" || name === "value_codec") return factory(name)(internal);
    return codecModule(name);
  } };
  return factory("v8")(internal);
}
function childOverlay(source: string) {
  const target = "return exports;";
  if (source.split(target).length !== 2) throw new Error("Fixture child hook is no longer unique");
  return source.replace(target, `return Object.assign(exports, {
    __fixtureShutdown() { for (const port of Array.from(localPorts.values())) portOps.discard(port); },
    __fixtureChild(channel, graph, id = 0) {
      children.set(id, { ref: true, channel, send: frame => channel.send(frame), pump: () => channel.pump(incoming), event() {} });
      members.set(routeKey([id]), { route: [id], group: "fixture" });
      claim(carriedPorts(graph), [id], true);
    },
    __fixtureOwners() { return Array.from(owners.keys()); },
    __fixtureWaiting() { return Array.from(pending.keys()); },
    __fixturePorts() { return Array.from(localPorts.keys()); }
  });`);
}
/**
 * Loads net.js into `internal`, which gives it the real waiter set, `addIoWaiter` and `pumpIo`.
 * Only what the module touches while loading is supplied; nothing here opens a socket.
 */
function sourceLoop(internal: { native: object; web: object; require(name: string): unknown; pumpIo?: () => boolean }, modules: Map<string, unknown>) {
  const unused = () => { throw new Error("No networking in this fixture"); };
  modules.set("http_common", { validateHeaderName: unused, validateHeaderValue: unused, validateMethod: unused, validatePath: unused, validateStatus: unused, outgoingHeaders: unused });
  modules.set("websocket", { clientClass: () => class {} });
  modules.set("poll", factory("poll")());
  modules.set("io_pump", factory("io_pump")(internal));
  Object.assign(internal.web, { Request, Response, Headers });
  modules.set("net", factory("net", undefined, "js")(internal));
  const pumpIo = internal.pumpIo;
  if (!pumpIo) throw new Error("net.js installed no pumpIo");
  return { pumpIo };
}
export interface TransferHooks {
  beforeDetach?: () => void;
  /** Runs when the program waits for something to happen. */
  whileWaiting?: () => void;
  /** The browser's own `Atomics.wait`, as this program finds it. */
  wait?: typeof Atomics.wait;
}
/** The real worker_channel.ts over these natives. */
export function sourceChannel(pipes: object, link?: ObjectLink): Channel {
  const modules: Record<string, unknown> = { poll: factory("poll")(), message_lines: factory("message_lines")() };
  return factory("worker_channel")({
    primordials: { Boolean }, web: globalThis, native: { ...native, ...pipes }, concatBytes: (parts: Uint8Array[]) => Buffer.concat(parts),
    require: (name: string) => modules[name],
  }).open(0, 1, link);
}

type SourceImmediate = { callback: () => void; active: boolean };
function dispatchImmediate(queue: ImmediateQueue<SourceImmediate>, active?: () => boolean) {
  for (let immediate = queue.shift(); immediate; immediate = queue.shift()) {
    if (!immediate.active) continue;
    if (active?.() !== false) immediate.callback();
    return;
  }
}
function enqueueImmediate(queue: ImmediateQueue<SourceImmediate>, state: { pending: number }, wake: () => void, callback: () => void, selected: boolean) {
  const immediate = { callback, active: true };
  try {
    if (selected) queue.pushFront(immediate);
    else queue.push(immediate);
    state.pending++;
    setImmediate(wake);
    return immediate;
  } catch (error) {
    if (selected) immediate.active = false;
    throw error;
  }
}
function sourceImmediateClock(active?: () => boolean) {
  const Constructor = factory("immediate_queue")();
  const queue: ImmediateQueue<SourceImmediate> = new Constructor();
  const state = { primordials: { Boolean }, pending: 0 };
  const wake = () => { state.pending--; dispatchImmediate(queue, active); };
  return {
    Constructor,
    timers: {
      setImmediate(callback: () => void) { return enqueueImmediate(queue, state, wake, callback, false); },
      queueSelectedTask(callback: () => void) { return enqueueImmediate(queue, state, wake, callback, true); },
    },
    pending: () => state.pending,
    queued: () => queue.length,
  };
}
/** With a channel it is a worker. The first frame there is that of its start, and `initialize` waits for it. */
export function sourcePorts(options: { sharedObjects?: SharedObjects; channel?: Channel | ((link?: ObjectLink) => Channel); active?: () => boolean; realLoop?: boolean; route?: readonly number[] } & TransferHooks = {}) {
  const source = sourceWeb();
  const runtimeNative = { ...native, now: () => performance.now(), procPoll() { options.whileWaiting?.(); return 1; }, transferArrayBuffers(buffers: ArrayBuffer[]) {
    options.beforeDetach?.();
    native.transferArrayBuffers(buffers);
  } };
  let codec: Codec | undefined;
  let pump: (() => void) | undefined;
  // The runtime's own event-loop waiter, so a test can run real steps.
  let waiter: BunWasm.IoWaiter | undefined;
  const env = options.channel ? { BUNWASM_WORKER_INIT: JSON.stringify({ route: options.route ?? [0], envGroup: "fixture", argv: ["bun", "child.ts"], execArgv: [] }), BUNWASM_WORKER_CONTROL: JSON.stringify({ input: 3, output: 4 }) } : {};
  const modules = new Map<string, unknown>([
    ["process", { env, execArgv: [], execPath: "bun", cwd: () => "/" }],
    ["events", source.events], ["structured_clone", { structuredClone }], ["net", {}],
    ["worker_channel", { open: (_input: number, _output: number, link?: ObjectLink) => typeof options.channel === "function" ? options.channel(link) : options.channel }], ["process_warning", { configure() {}, emitWarning() {} }], ["poll", factory("poll")()],
    ["worker_codec", { create(hooks: CodecHooks) { codec = factory("worker_codec")({ primordials: { Boolean }, web: globalThis, native: runtimeNative, require: codecModule }).create(hooks); return codec; } }],
  ]);
  const lifecycle: Pick<BunWasm.Internal, "workerStartup" | "workerErrorData" | "clonePorts" | "workerExit"> = {};
  const clock = sourceImmediateClock(options.active);
  modules.set("immediate_queue", clock.Constructor);
  const runtimeInternal = {
    native: runtimeNative,
    realTimers: clock.timers, messagePortRefs: new Set<object>(), sharedObjects: options.sharedObjects,
    require(name: string) { if (!modules.has(name)) throw new Error(`Unexpected module ${name}`); return modules.get(name); },
    concatBytes: (parts: Uint8Array[]) => Buffer.concat(parts),
    builtin: () => ({ createRequire: () => () => { throw new Error("No fixture preloads"); } }),
    addIoWaiter(value: BunWasm.IoWaiter) { waiter = value; return value; },
    set workerPump(callback: () => void) { pump = callback; },
  };
  const internal = Object.assign(source.internal, runtimeInternal, lifecycle);
  Object.defineProperties(internal, Object.getOwnPropertyDescriptors(runtimeInternal));
  // The runtime's own I/O loop (net.js): its waiter set and the pumpIo the engine driver calls.
  const loop = options.realLoop ? sourceLoop(internal, modules) : undefined;
  // It takes the place of the realm's own, and this realm is the test's.
  const wait = Atomics.wait;
  if (options.wait) Atomics.wait = options.wait;
  const runtime: PortsRuntime = factory("worker_threads", childOverlay, "ts", { ...source.globals, URL })(internal);
  const atomicsWait = Atomics.wait;
  Atomics.wait = wait;
  if (!codec || !pump) throw new Error("Missing codec or pump");
  /** One ordinary event-loop step of this runtime's waiter, housekeeping included. */
  const step = () => waiter?.step();
  /** One pass of the real I/O loop over every registered waiter, as the driver runs it. */
  const pumpIo = () => { if (!loop) throw new Error("This runtime was made without the real loop"); return loop.pumpIo(); };
  return Object.assign(runtime, { codec, pump, step, pumpIo, internal, atomicsWait,
    pendingImmediateCallbacks: clock.pending,
    queuedImmediateTasks: clock.queued,
  });
}

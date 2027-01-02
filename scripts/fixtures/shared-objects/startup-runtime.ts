import { readFileSync } from "node:fs";
import { createContext, runInContext, runInNewContext } from "node:vm";
import { isWasmMemoryBuffer, transferArrayBuffers } from "../../../web/src/buffer-transfer";
import { bootstrapFailure } from "../../../web/src/bootstrap-failure";
import { createScriptEvaluation } from "../../../web/src/script-evaluation.ts";
import type { ObjectPort } from "../../../web/src/shared-objects/program";
import type { Graph } from "./runtime-types";
import type { SourcePort } from "./source-runtime";

interface Threads {
  readonly workerData: unknown;
  readonly parentPort: SourcePort | null;
  getEnvironmentData(key: unknown): unknown;
  initialize(): void;
  receiveMessageOnPort(port: unknown): { message: unknown } | undefined;
  MessageChannel: new() => { port1: SourcePort; port2: SourcePort };
}
interface StartupInternal extends Pick<BunWasm.Internal, "sharedObjects" | "workerPump" | "workerStartup" | "workerErrorData" | "clonePorts"> {
  realTimers: import("../../../crates/bunwasm-runtime/src/js/immediate_queue-types").ImmediateTimers;
  runMain(path: string): void;
  runTimers(): number;
  require(name: "worker_threads"): Threads;
}
const runtimeRoot = new URL("../../../crates/bunwasm-runtime/src/js/", import.meta.url);
const engineSource = readFileSync(new URL("../../../web/src/engine-host.js", import.meta.url), "utf8")
  .replace(/^import .*;\n/gm, "").replace("export function startEngineHost", "function startEngineHost");
const EngineHost = runInNewContext(engineSource.concat("\nEngineHost;"), {
  TextEncoder, TextDecoder, URL, Blob, setTimeout, clearTimeout, queueMicrotask,
  bootstrapFailure, createScriptEvaluation, isWasmMemoryBuffer, transferArrayBuffers, hostCrypto() { return undefined; },
});
/** The worker's ends of the pipes from and to its parent. */
const INPUT = 3, OUTPUT = 4;
const EAGAIN = -6;
export function startupRuntime(options: { sharedObjects?: ObjectPort; graph: Graph; execArgv?: string[]; preload?(path: string): void }) {
  const frames: unknown[] = [], exits: number[] = [], failures: unknown[] = [], entries: unknown[] = [];
  const preloads: string[] = [], wakeups: number[] = [];
  let closes = 0;
  const execArgv: string[] = [];
  const { objects, root, nodes } = options.graph;
  const start = { kind: "start", objects: objects?.length, body: { graph: { root, nodes } } };
  const input = [new TextEncoder().encode(JSON.stringify(start) + "\n")];
  const process = { env: {
    BUNWASM_WORKER_INIT: JSON.stringify({ route: [0], envGroup: "startup", argv: ["bun", "/entry.ts"], execArgv: options.execArgv ?? [], hasOwnPreloads: true }),
    BUNWASM_WORKER_CONTROL: JSON.stringify({ input: INPUT, output: OUTPUT }),
  }, execArgv, execPath: "bun", cwd: () => "/" };
  const context = createContext({
    EventTarget, Event, MessageEvent, DOMException, URL, TextEncoder, TextDecoder, Blob,
    SharedArrayBuffer, ArrayBuffer, Uint8Array, Int32Array, DataView,
  });
  const modules: Record<string, unknown> = {
    process, structured_clone: { structuredClone }, net: {},
    text_decoder: TextDecoder, streams: {}, stream_context: {}, body_streams: {}, readable_stream_methods: {}, stream_inspect: {},
    crypto: () => {}, global_events: () => {}, console: {}, bun: {},
    process_warning: { configure() {} },
  };
  const empty = new Set(["stack_trace", "exit_provenance", "loop_scheduler", "builtins", "bun_builtin_globals", "function", "fake_timers"]);
  const native = {
    engine: "host", procAdopt: () => 0, contextHooks: false, prepareVersion: 6,
    procRead: () => input.shift() ?? EAGAIN,
    procWriteOnce(_fd: number, bytes: Uint8Array) {
      for (const line of new TextDecoder().decode(bytes).trimEnd().split("\n")) frames.push(JSON.parse(line));
      return bytes.length;
    },
    procClose(fd: number) { if (fd === INPUT) closes++; return 0; },
    platformInfo: { version: Bun.version, arch: "x64" }, timeOrigin: () => performance.timeOrigin,
    mainPath: () => "/entry.ts", now: () => performance.now(), getAsyncContext() {}, setAsyncContext() {},
    utf8Encode: (text: string) => new TextEncoder().encode(text),
    base64Encode: (bytes: Uint8Array) => Buffer.from(bytes).toString("base64"),
    base64Decode: (text: string) => new Uint8Array(Buffer.from(text, "base64")),
    transferArrayBuffers: (buffers: ArrayBuffer[]) => structuredClone(undefined, { transfer: buffers }),
    runMode: () => "once", tlsDispose() {}, closeAllDirs() {}, restoreTerminal() {}, mapPosition() { return null; }, hostUseModuleRecords() {},
    writeStderr(text: string) { failures.push(text); },
    loadPolyfill(name: string) {
      if (name in modules) return () => modules[name];
      if (empty.has(name)) return () => ({});
      const sources = ["web", "events", "received_value", "web_brand", "url_search_params", "url_pairs", "url_errors", "object_urls", "stack_capability", "immediate_queue", "poll", "worker_threads", "worker_codec", "worker_channel", "message_lines", "module_compile", "source_prepare", "import_requests"];
      if (!sources.includes(name)) throw new Error(`Unexpected startup module ${name}`);
      const source = readFileSync(new URL(`${name}.${name === "web" ? "js" : "ts"}`, runtimeRoot), "utf8");
      return runInContext(new Bun.Transpiler({ loader: "ts" }).transformSync(`globalThis.factory = ${source}`), context);
    },
  };
  const bootstrap = runInContext(readFileSync(new URL("bootstrap.js", runtimeRoot), "utf8"), context);
  const done = Promise.withResolvers<number>();
  let internal: StartupInternal | undefined;
  const host = Object.assign(Object.create(EngineHost.prototype), {
    o: { sharedObjects: options.sharedObjects, onExit(code: number) { exits.push(code); } },
    exited: false, pendingAsync: 0, timer: null,
    wasm: { describe: () => ({ entry: { kind: "run", main: "/entry.ts" } }) },
    buildNative(this: { valueNatives(): object }) { return Object.assign(this.valueNatives(), native); },
    evalPolyfill() { return bootstrapInternal; },
    installGlobals() {}, wrapPromiseJobs() {}, createRecords() { return null; }, watchRejections() {}, flush() {},
    schedule(delay: number) { wakeups.push(delay); },
    uncaught(this: { exit(code: number): void }, error: unknown) { failures.push(error); this.exit(1); },
    resolveDone: done.resolve,
  });
  function bootstrapInternal(binding: object) {
    internal = bootstrap(binding);
    if (!internal) throw new Error("Missing bootstrap internal");
    internal.runMain = () => entries.push(internal?.require("worker_threads").workerData);
    return internal;
  }
  function loadPreload(path: string) { preloads.push(path); options.preload?.(path); }
  function preloadBuiltin() { return { createRequire: () => loadPreload }; }
  function workerFactory(value: { addIoWaiter: () => void; builtin: () => unknown }) {
    value.addIoWaiter = () => {};
    value.builtin = preloadBuiltin;
    return load("worker_threads")(value);
  }
  const load = native.loadPolyfill;
  native.loadPolyfill = name => name === "worker_threads" ? workerFactory : load(name);
  return { host, done: done.promise, frames, exits, failures, entries, preloads, wakeups, process,
    get internal() { if (!internal) throw new Error("Startup did not finish constructing internal"); return internal; },
    get closes() { return closes; },
  };
}

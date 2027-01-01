import { installNativeStreamState } from "../../web/src/native-stream-state.ts";
import * as webStreams from "node:stream/web";
import { spawnSync, type SpawnOptions, type SpawnSyncOptionsWithStringEncoding } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { isatty } from "node:tty";
import { createContext, runInContext } from "node:vm";
import type { Readable } from "node:stream";
import { realmReadableStream } from "./realm-readable-stream.ts";
import { nativeTextDecoderCodec } from "./native-text-decoder.ts";
import { builtinNatives } from "../runtime-module.ts";

type ConsumedBlob = {
  readonly size: number;
  readonly type: string;
  text(): Promise<string>;
};

export type Consumers = {
  blob(stream: unknown): Promise<ConsumedBlob>;
  arrayBuffer(stream: unknown): Promise<ArrayBuffer>;
  bytes(stream: unknown): Promise<Uint8Array>;
  buffer(stream: unknown): Promise<Uint8Array>;
  text(stream: unknown): Promise<string>;
  json(stream: unknown): Promise<unknown>;
};

type RuntimeRequire = {
  (name: "node:stream/consumers" | "stream/consumers"): Consumers;
  (name: "node:module"): typeof import("node:module");
  (name: "node:stream"): { Readable: typeof Readable };
  resolve(name: string): string;
};
type Runtime = {
  makeRequire(filename: string): RuntimeRequire;
  initImportMeta(meta: object, filename: string, main: boolean): void;
  runTicks(): void;
  runTimers(): number;
};

export function runOwned(command: string, args: string[], timeout = 4000) {
  const ownsGroup = process.env.BUNWASM_CONSUMERS_CHILD !== "1";
  const options: SpawnSyncOptionsWithStringEncoding & Pick<SpawnOptions, "detached"> = {
    encoding: "utf8", timeout, detached: ownsGroup,
    env: { ...process.env, BUNWASM_CONSUMERS_CHILD: "1" },
  };
  const result = spawnSync(command, args, options);
  if (!ownsGroup || result.pid <= 0) return result;
  try { process.kill(-result.pid, "SIGKILL"); }
  catch (error) {
    if (!(error instanceof Error) || !("code" in error) || error.code !== "ESRCH") throw error;
  }
  return result;
}

export function sourceModuleTools(scratch: string) {
  const resolver = readFileSync(join(sourceRoot, "crates/bunwasm-runtime/src/resolve.rs"), "utf8");
  const tables = resolver.slice(resolver.indexOf("pub const NODE_BUILTINS:"), resolver.indexOf("pub fn builtin_name("));
  const builtin = resolver.slice(resolver.indexOf("pub fn builtin_name("), resolver.indexOf("/// Lexically normalize"));
  if (!tables || !builtin) throw new Error("Missing production module functions");
  const source = join(scratch, "module-tools.rs");
  const binary = join(scratch, "module-tools");
  writeFileSync(source, `${tables}\n${builtin}\nfn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    for spec in args { println!("{}", builtin_name(&spec).unwrap_or_default()); }
  }\n`);
  const compile = runOwned("rustc", ["--crate-name", "module_tools", source, "-o", binary], SOURCE_BUILD_HANG_CAP_MS);
  if (compile.status !== 0) throw new Error(`Compile production module helpers: ${compile.stderr}`, { cause: compile.error });
  return (names: string[]) => {
    const result = runOwned(binary, names, 1000);
    if (result.status !== 0) throw new Error(`Production module helper: ${result.stderr}`, { cause: result.error });
    return result.stdout;
  };
}

/** Hang cap for the one-time runtime build; it catches a stuck build, not a slow one. */
export const SOURCE_BUILD_HANG_CAP_MS = 180_000;

const sourceRoot = resolve(import.meta.dirname, "../..");
const polyfillDirectory = join(sourceRoot, "crates/bunwasm-runtime/src/js");
const emittedPolyfills = new Map<string, string>();

/**
 * Emits every TypeScript runtime polyfill with one batched transpiler process and caches the result
 * for the whole test process. Call it from `beforeAll` with `SOURCE_BUILD_HANG_CAP_MS` so the build
 * does not count against a single test's time limit.
 */
export function prepareSourceRuntime(scratch: string) {
  if (emittedPolyfills.size > 0) return;
  const names = readdirSync(polyfillDirectory)
    .filter(file => file.endsWith(".ts") && !file.endsWith(".d.ts"))
    .map(file => file.slice(0, -3));
  const pairs = names.flatMap(name => [join(polyfillDirectory, `${name}.ts`), join(scratch, `${name}.js`)]);
  const script: string[] = [join(sourceRoot, "scripts/transpile-runtime.ts"), "--batch"];
  const result = runOwned("node", script.concat(pairs), SOURCE_BUILD_HANG_CAP_MS);
  if (result.status !== 0) throw new Error(`Emit runtime polyfills: ${result.stderr}`, { cause: result.error });
  const direct = runOwned("node", [join(sourceRoot, "scripts/generate-direct-stream.ts"),
    join(sourceRoot, "web/src/native-direct-stream.ts"), join(scratch, "direct_stream.js")], SOURCE_BUILD_HANG_CAP_MS);
  if (direct.status !== 0) throw new Error(`Emit direct stream adapter: ${direct.stderr}`, { cause: direct.error });
  for (const name of names.concat("direct_stream")) emittedPolyfills.set(name, readFileSync(join(scratch, `${name}.js`), "utf8"));
}

export function sourceRuntime(scratch: string, options: {
  processIdentity?(): [number, number];
  procKill?(pid: number, signal: number): number;
} = {}) {
  prepareSourceRuntime(scratch);
  const emitted = new Map<string, string>();
  installNativeStreamState();
  const context = createContext({ ...webStreams, queueMicrotask, setTimeout, clearTimeout, setInterval, clearInterval, TextEncoder, TextDecoder, ReadableStream: realmReadableStream(), WritableStream, TransformStream, TextEncoderStream, TextDecoderStream, URL });
  function loadPolyfill(name: string) {
    const source = emittedPolyfills.get(name) ?? readFileSync(join(polyfillDirectory, `${name}.js`), "utf8");
    emitted.set(name, source);
    return runInContext(source, context, { filename: `bun-wasm:${name}` });
  }
  const resolver = readFileSync(join(sourceRoot, "crates/bunwasm-runtime/src/resolve.rs"), "utf8");
  const list = resolver.match(/pub const NODE_BUILTINS: &\[&str\] = &\[([^\]]+)\]/)?.[1];
  if (!list) throw new Error("Missing production builtin resolver table");
  const builtins = new Set(Array.from(list.matchAll(/"([^"]+)"/g), match => match[1]));
  const encoder = new TextEncoder();
  const codec = nativeTextDecoderCodec();
  const bootstrap: (native: object) => Runtime = loadPolyfill("bootstrap");
  let tick: () => void;
  const runtime = bootstrap({
    ...builtinNatives(),
    evalBuiltin: (source: string, filename: string): unknown => runInContext(source, context, { filename }),
    modulePath: (name: string) => name,
    preparedSourceName: () => undefined, preparedColumns: new Map(),
    platformInfo: { version: "1.4.4", arch: "wasm32", os: "linux", revision: "a145d020" },
    mainPath: () => "/entry.ts",
    cwd: () => "/",
    env: () => ({}),
    argv: () => ["bun", "/entry.ts"],
    execArgv: () => [], processIdentity: options.processIdentity ?? (() => [42, 7]),
    execPath: () => "/bun",
    signalDisposition: () => 0, procKill: options.procKill,
    setAsyncContext: (_value: unknown) => {},
    isatty,
    now: () => performance.now(),
    timeOrigin: () => performance.timeOrigin,
    nanoseconds: () => performance.now() * 1e6,
    utf8Encode: (value: string) => encoder.encode(value),
    utf8Decode: (value: Uint8Array, fatal: boolean) => new TextDecoder("utf-8", { fatal, ignoreBOM: true }).decode(value),
    streams: codec.streams,
    loadPolyfill,
    mapPosition: () => null,
    resolve(specifier: string) {
      const bare = specifier.startsWith("node:") ? specifier.slice(5) : specifier;
      if (!builtins.has(bare)) throw new Error(`No such built-in module: ${specifier}`);
      return `node:${bare}`;
    },
    getAsyncContext: () => undefined,
    scheduleTick: () => queueMicrotask(() => tick()),
  });
  tick = () => runtime.runTicks();
  return {
    context,
    runtime,
    emitted,
    decoderHandles: codec.handles,
    consumers(): Consumers { return runtime.makeRequire("/entry.ts")("node:stream/consumers"); },
    constructors() {
      const require = runtime.makeRequire("/entry.ts");
      const ReadableStream: typeof globalThis.ReadableStream = runInContext("ReadableStream", context);
      return { Readable: require("node:stream").Readable, ReadableStream };
    },
    async run<T>(action: () => Promise<T>): Promise<T> {
      let done = false;
      const result = action();
      void result.then(() => { done = true; }, () => { done = true; });
      while (!done) {
        runtime.runTicks();
        runtime.runTimers();
        await new Promise<void>(resolve => setImmediate(resolve));
      }
      return result;
    },
  };
}

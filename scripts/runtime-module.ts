import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { types } from "node:util";
import { runInThisContext } from "node:vm";

const runtime = new URL("../crates/bunwasm-runtime/", import.meta.url);
const hostRequire = createRequire(import.meta.url);
const text = (path: string) => readFileSync(new URL(path, runtime), "utf8");

/** Some of the tests that use this run in Node. */
function withoutTypes(source: string): string {
  if (typeof Bun !== "undefined") return new Bun.Transpiler({ loader: "ts" }).transformSync(source);
  return (hostRequire("node:module") as typeof import("node:module")).stripTypeScriptTypes(source);
}

/** A TypeScript module of the runtime, made with what a test has for its `internal`. */
export function runtimeModule<Module = unknown>(name: string, internal: object = {}): Module {
  const source = text(`src/js/${name}.ts`).trimEnd().replace(/;$/, "");
  const code = withoutTypes(`globalThis.__runtimeModule = ${source}`);
  const holder = globalThis as { __runtimeModule?: (internal: object) => Module };
  runInThisContext(code, { filename: `bun-wasm:${name}` });
  const factory = holder.__runtimeModule;
  delete holder.__runtimeModule;
  if (!factory) throw new Error(`${name} is not a module of the runtime`);
  return factory(internal);
}

/** A generated Rust table of literals, which reads as JavaScript. */
function table<Row>(file: string, name: string): readonly Row[] {
  const source = text(`generated/builtins/${file}`);
  const start = source.indexOf("&[", source.indexOf(`pub static ${name}:`) + `pub static ${name}: &[`.length);
  return runInThisContext(source.slice(source.indexOf("[", start), source.indexOf("];", start) + 1)) as Row[];
}

/** The natives that give Bun's own modules, from the generated files. */
export function builtinNatives() {
  const names = table<string>("registry.rs", "BUN_BUILTIN_NAMES");
  const hooks = table<string>("bindings.rs", "BUN_BUILTIN_HOOK_NAMES");
  const errors = table<string[]>("bindings.rs", "BUN_BUILTIN_ERRORS");
  const embedded = new Set(Array.from(text("generated/builtins/registry.rs").matchAll(/^ {4}\((\d+),/gm), match => Number(match[1])));
  return {
    bunBuiltinNames: () => names,
    bunBuiltinHookName: (id: number) => hooks[id],
    bunBuiltinError: (id: number) => errors[id],
    bunBuiltinSource: (id: number) => embedded.has(id) ? text(`generated/builtins/${id}.js`) : undefined,
    evalBuiltin: (source: string, filename: string): unknown => runInThisContext(source, { filename }),
    isError: types.isNativeError, isPromise: types.isPromise, isProxy: types.isProxy,
    getAsyncContext: () => undefined, setAsyncContext() {},
  };
}

export interface RuntimeInternal {
  native: Record<string, unknown>;
  require(name: string): unknown;
  builtin(name: string): unknown;
  [member: string]: unknown;
}

/** An `internal` of the runtime's own modules: what a test gives stands before them, and the host has the modules of Node. */
export function runtimeInternal(given: { native?: object; modules?: Record<string, unknown>; builtins?: Record<string, unknown> } & Record<string, unknown> = {}): RuntimeInternal {
  const { native, modules = {}, builtins = {}, ...members } = given;
  const loaded: Record<string, unknown> = modules;
  const internal: RuntimeInternal = {
    primordials: { Boolean },
    // What bootstrap.js captures before a program runs.
    stringIntrinsics: { slice: Function.prototype.call.bind(String.prototype.slice), indexOf: Function.prototype.call.bind(String.prototype.indexOf) },
    builtinFactories: {},
    nextTick: process.nextTick,
    native: { ...builtinNatives(), ...native },
    require: name => loaded[name] ??= runtimeModule(name, internal),
    builtin: name => builtins[name] ?? hostRequire(name),
    ...members,
  };
  internal.bunBuiltinGlobals ??= internal.require("bun_builtin_globals");
  internal.describeReceived ??= (internal.require("received_value") as { describeReceived: unknown }).describeReceived;
  return internal;
}

import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { createHash } from "node:crypto";
import ts from "typescript-api";
import { runtimeModule } from "./runtime-module.ts";
import { withoutPrimordials } from "./runtime-syntax";

// Tests here start real processes or browsers. The limit only catches a hang.
setDefaultTimeout(120_000);

const root = resolve(import.meta.dir, "..");
const scratch = mkdtempSync(join(process.env.TMPDIR ?? "/work/tmp", "bun-wasm-core-adapters-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function emit(name: string, compact = false) {
  const output = join(scratch, `${name}-${compact ? "compact" : "stripped"}.js`);
  const command = compact ? "bun" : "node";
  const args = [command, join(root, "scripts/transpile-runtime.ts"), join(root, `crates/bunwasm-runtime/src/js/${name}.ts`), output];
  if (compact) args.push("--minify-whitespace");
  const result = Bun.spawnSync(args, { stdout: "pipe", stderr: "pipe" });
  expect(result.exitCode).toBe(0);
  return readFileSync(output, "utf8");
}

function thrownName(action: () => unknown) {
  try {
    action();
  } catch (error) {
    return error && typeof error === "object" && "name" in error ? error.name : undefined;
  }
  return undefined;
}

function syntaxHash(source: string) {
  const file = ts.createSourceFile("runtime.js", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  function syntax(node: ts.Node): unknown {
    const children = node.getChildren(file).filter(child => child.kind !== ts.SyntaxKind.EndOfFileToken
      && !(ts.isArrowFunction(node) && (child.kind === ts.SyntaxKind.OpenParenToken || child.kind === ts.SyntaxKind.CloseParenToken)));
    return [node.kind, children.length ? children.map(syntax) : node.getText(file)];
  }
  return createHash("sha256").update(JSON.stringify(syntax(file))).digest("hex");
}

function withoutBuiltinLoaderDeltas(source: string) {
  const file = ts.createSourceFile("runtime.js", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const properties: ts.PropertyAssignment[] = [];
  const provided: ts.VariableStatement[] = [];
  function visit(node: ts.Node) {
    if (ts.isPropertyAssignment(node) && node.name.getText(file) === "processBindingConstants") properties.push(node);
    if (ts.isVariableStatement(node) && node.declarationList.declarations[0]?.name.getText(file) === "runtimeProvided") provided.push(node);
    ts.forEachChild(node, visit);
  }
  visit(file);
  expect(properties).toHaveLength(1);
  expect(provided).toHaveLength(1);
  const property = properties[0];
  const providedMap = provided[0];
  if (!property || !providedMap) throw new Error("Missing WASI filesystem constants hook or runtime-provided module map");
  expect(property.getText(file).replace(/\s/g, "")).toBe('processBindingConstants:{getfs(){returninternal.require("node_fs").fs.constants;},}');
  expect(source[property.end]).toBe(",");
  // Internal modules the runtime serves itself (scripts/bun-builtins.json runtimeProvided).
  expect(providedMap.getText(file).replace(/\s/g, "")).toBe('construntimeProvided={"internal:assert/utils":()=>{internal.require("assert");return{innerOk:internal.innerOk};},"internal:errors":fetchInternal("internal:errors"),"internal:fs/streams":()=>internal.require("terminal_streams"),"internal:repl/node-shims":fetchInternal("internal:repl/node-shims"),"internal:streams/add-abort-signal":fetchInternal("internal:streams/add-abort-signal"),"internal:streams/destroy":fetchInternal("internal:streams/destroy"),"internal:streams/duplex":()=>internal.builtin("node:stream").Duplex,"internal:streams/end-of-stream":fetchInternal("internal:streams/end-of-stream"),"internal:streams/readable":fetchInternal("internal:streams/readable"),"internal:streams/writable":fetchInternal("internal:streams/writable"),"internal:tls":fetchInternal("internal:tls"),"internal:util/inspect":fetchInternal("internal:util/inspect"),"internal:webstreams_adapters":fetchInternal("internal:webstreams_adapters"),};');
  expect(providedMap.end).toBeLessThan(property.pos);
  const providedLookup = "      const provided = runtimeProvided[name];\n      if (provided) return provided();\n";
  expect(source.split(providedLookup)).toHaveLength(2);
  const builtinEvaluation = 'native.evalBuiltin(source, `bun-builtin:${name}`)';
  expect(source.split(builtinEvaluation)).toHaveLength(2);
  return (source.slice(0, providedMap.pos) + source.slice(providedMap.end, property.pos) + source.slice(property.end + 1))
    .replace(providedLookup, "")
    .replace(builtinEvaluation, 'native.evalScript(source, `bun-builtin:${name}`)');
}

function stackDescriptorRecords(source: string): { target: string; properties: string[]; nullPrototype: boolean }[] {
  const file = ts.createSourceFile("stack_trace.ts", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const records: { target: string; properties: string[]; nullPrototype: boolean }[] = [];
  function descriptorRecord(descriptor: ts.Expression) {
    const fields = ts.isCallExpression(descriptor)
      && descriptor.expression.getText(file) === "nullPrototypeDescriptor"
      ? descriptor.arguments[0]
      : descriptor;
    if (!fields || !ts.isObjectLiteralExpression(fields)) return undefined;
    const nullPrototype = ts.isCallExpression(descriptor)
      || fields.properties.some(property => ts.isPropertyAssignment(property)
        && property.name?.getText(file) === "__proto__"
        && property.initializer.kind === ts.SyntaxKind.NullKeyword);
    return { properties: fields.properties.map(property => property.name?.getText(file) ?? "<computed>"), nullPrototype };
  }
  function visit(node: ts.Node): void {
    if (ts.isCallExpression(node) && node.expression.getText(file) === "Object.defineProperty") {
      const [target, key, descriptor] = node.arguments;
      if (!target || !key || !descriptor) {
        ts.forEachChild(node, visit);
        return;
      }
      if (ts.isStringLiteral(key) && key.text === "stack") {
        const record = descriptorRecord(descriptor);
        if (record) records.push({ target: target.getText(file), ...record });
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  return records;
}

function defineStackFromPrototype(prototype: object, fields: PropertyDescriptor): { stack?: unknown } {
  const descriptor = Object.assign(Object.create(prototype), fields);
  const target = {};
  Object.defineProperty(target, "stack", descriptor);
  return target;
}

function defineStackWithNullPrototype(fields: PropertyDescriptor): { stack?: unknown } {
  const descriptor = Object.assign(Object.create(null), fields);
  const target = {};
  Object.defineProperty(target, "stack", descriptor);
  return target;
}

const originalTokens = {
  // Re-pinned for Firefox's stack accessor and InternalError, the program's stack limit, and
  // a formatter read from its data descriptor. WebKit maps uncaught blob frames before the worker exits.
  stack_trace: "2af5b72a78e14f00413f5ba8d10f250a5ec634855d83bddbc6f91e54b6e4a26d",
  // Re-pinned for the thirdparty fetch modules, fast-utf8-stream, and node:stream/iter's
  // runtime-provided stream/error/validator internals and AbortError/makeErrorWithCode delegation.
  // Re-pinned for errors from Bun's own table, native hooks by name, and the intrinsics of node:test, node:dns and node:cluster.
  // Re-pinned for node:readline and node:tty: the terminal's functions, and the code in the text of an error. The
  // methods of Promise come with the globals that bun_builtin_globals.ts keeps.
  bun_builtins: "c71b66af7c592c9c00efa95b17e2b0d7affee051185b7fcddcd1787a435b53d7",
};
const originalEmbeddedBytes = { stack_trace: 9100, bun_builtins: 7651 };

for (const [label, before, after] of [
  ["true names", "return this.#frame.name || null;", 'return this.#frame.name || "";'],
  ["top-level predicate", "return !this.getFunctionName();", "return !!this.getFunctionName();"],
  ["cached formatter result", "return store(target, value);", "return store(target, raw);"],
] satisfies [string, string, string][]) {
  test(`frame-kind normalization still rejects an unrelated change to ${label}`, () => {
    const source = emit("stack_trace");
    expect(source.split(before)).toHaveLength(2);
    expect(syntaxHash(source.replace(before, after))).not.toBe(originalTokens.stack_trace);
  });
}

for (const [label, before, after] of [
  ["parsed anonymous flag", "this.#frame.anonymousFunction === true", "this.#frame.anonymousFunction !== true"],
] satisfies [string, string, string][]) {
  test(`frame-kind normalization requires the reviewed ${label}`, () => {
    const source = emit("stack_trace");
    expect(source.split(before)).toHaveLength(2);
    expect(syntaxHash(source.replace(before, after))).not.toBe(originalTokens.stack_trace);
  });
}

test("emitted parsed CallSites keep true names and pass only the anonymous presentation flag", () => {
  const result = runInNewContext(`
    class RuntimeError {}
    Object.defineProperty(RuntimeError.prototype, "stack", { configurable: true, get() { return "raw"; } });
    RuntimeError.captureStackTrace = target => Object.defineProperty(target, "stack", { value: "raw", configurable: true });
    globalThis.Error = RuntimeError;
    const records = [
      { name: "", file: "/same.ts", line: 1, column: 2, anonymousFunction: true },
      { name: "", file: "/same.ts", line: 1, column: 2 },
      { name: "anonymous", file: "/same.ts", line: 1, column: 2 },
    ];
    (${emit("stack_trace")})({
      primordials: { Boolean }, native: {}, mappedCallSites: new WeakSet(), programStackLimit: () => undefined, defineHidden: Object.assign,
      require: () => ({ parseStack: () => records }),
      formatCallSite: (site, identity, anonymous) => JSON.stringify([site.getFunctionName(), identity, anonymous]),
    });
    Error.prepareStackTrace = (_error, sites) => sites.map(site => [site.getFunctionName(), String(site)]);
    const holder = {};
    Error.captureStackTrace(holder);
    holder.stack;
  `);
  expect(result).toEqual([
    [null, "[null,false,true]"], [null, "[null,false,false]"], ["anonymous", '["anonymous",false,false]'],
  ]);
});

test("stack descriptor records use null prototypes", () => {
  const source = readFileSync(join(root, "crates/bunwasm-runtime/src/js/stack_trace.ts"), "utf8");
  const records = stackDescriptorRecords(source);
  expect(records).toEqual([
    { target: "target", properties: ["__proto__", "value", "writable", "configurable", "enumerable"], nullPrototype: true },
    // Spreads the browser's own descriptor, whose fields are all its own.
    { target: "Error.prototype", properties: ["<computed>", "get"], nullPrototype: false },
    { target: "target", properties: ["__proto__", "configurable", "enumerable", "get", "set"], nullPrototype: true },
  ]);
});

test("null-prototype descriptors ignore synthetic inherited descriptor fields", () => {
  expect(() => defineStackFromPrototype({ get() { return "inherited getter"; } }, {
    value: "formatted",
    writable: true,
    configurable: true,
    enumerable: false,
  })).toThrow(TypeError);
  expect(() => defineStackFromPrototype({ value: "inherited value" }, {
    configurable: true,
    enumerable: false,
    get() { return "formatted"; },
    set() {},
  })).toThrow(TypeError);
  expect(defineStackWithNullPrototype({
    value: "formatted",
    writable: true,
    configurable: true,
    enumerable: false,
  }).stack).toBe("formatted");
  expect(defineStackWithNullPrototype({
    configurable: true,
    enumerable: false,
    get() { return "formatted"; },
    set() {},
  }).stack).toBe("formatted");
});

for (const [name, hash] of Object.entries(originalTokens)) {
  test(`stripped ${name} keeps every original executable token`, () => {
    const source = withoutPrimordials(emit(name));
    expect(syntaxHash(name === "bun_builtins" ? withoutBuiltinLoaderDeltas(source) : source)).toBe(hash);
  });

  test(`embedded ${name} does not grow after TypeScript erasure`, () => {
    expect(Buffer.byteLength(emit(name, true))).toBeLessThanOrEqual(originalEmbeddedBytes[name as keyof typeof originalEmbeddedBytes]);
  });
}

test("compact factories preserve strict classic-script semantics", () => {
  for (const name of Object.keys(originalTokens)) {
    const source = emit(name, true);
    expect(thrownName(() => runInNewContext(`(function () { return (${source}).caller; })()`))).toBe("TypeError");
  }

  const source = emit("stack_trace", true);
  expect(thrownName(() => runInNewContext(`(function () {
    (${source})({ primordials: { Boolean }, native: { engine: "jsc" }, defineHidden: Object.assign });
    return Error.captureStackTrace.caller;
  })()`))).toBe("TypeError");
});

test("emitted builtin loader keeps caches, private symbols and unsupported errors", () => {
  const factory = runInNewContext(emit("bun_builtins", true));
  let evaluations = 0;
  const builtin = { fallback: true };
  const loader = factory({
    primordials: { Boolean },
    bunBuiltinGlobals: { Array, Error, Function, Map, Object, Proxy, RangeError, Reflect, Set, String, Symbol, SyntaxError, TypeError, URIError },
    require: (name: string) => ({ bun_native_errors: runtimeModule("bun_native_errors"), bun_native_hooks: () => () => undefined })[name],
    native: {
      bunBuiltinNames: () => ["selected", "node:fallback", "cycle"],
      bunBuiltinSource: (id: number) => id === 1 ? undefined : String(id),
      bunBuiltinHookName: () => "js2native_wrap_missing",
      bunBuiltinError: () => ["ERR_INVALID_URI", "URIError", "URIError", "URI malformed"],
      evalBuiltin(source: string) {
        evaluations++;
        if (source === "2") return (hooks: { createInternalModuleById(id: number): unknown }) => hooks.createInternalModuleById(2);
        return (hooks: Record<string, unknown>) => hooks;
      },
    },
    builtin: () => builtin,
  });
  const hooks = loader.require("selected");
  expect(loader.require(0)).toBe(hooks);
  expect(loader.require("node:fallback")).toBe(builtin);
  expect(evaluations).toBe(1);
  const target = {};
  hooks.putByIdDirectPrivate(target, "key", 7);
  expect(hooks.getByIdDirectPrivate(target, "key")).toBe(7);
  expect(hooks.privateName("key")).toBe(hooks.privateName("key"));
  expect(Object.keys(target)).toEqual([]);
  expect(hooks.makeErrorWithCode(0)).toMatchObject({ name: "URIError", code: "ERR_INVALID_URI" });
  expect(String(hooks.makeErrorWithCode(0))).toBe("URIError [ERR_INVALID_URI]: URI malformed");
  expect(() => hooks.lazy(0)()).toThrow("not implemented");
  expect(() => loader.require("missing")).toThrow("module -1");
  expect(() => loader.require("cycle")).toThrow("circular initialization of cycle");
  expect(() => hooks.missingIntrinsic).toThrow("intrinsic $missingIntrinsic");
});

test("emitted stack adapter leaves host hooks intact", () => {
  const context = { internal: { primordials: { Boolean }, native: { engine: "host" }, hasNativeStackTrace: true, defineHidden: Object.assign, require() {} } };
  const source = emit("stack_trace", true);
  expect(runInNewContext(`const capture = Error.captureStackTrace; (${source})(internal); Error.captureStackTrace === capture`, context)).toBe(true);
});

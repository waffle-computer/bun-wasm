import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { runInThisContext } from "node:vm";
import { runtimeModule } from "./runtime-module";

const source = readFileSync(new URL("../crates/bunwasm-runtime/src/js/builtins.js", import.meta.url), "utf8");
const installBuiltins = runInThisContext(source, { filename: "bun-wasm:builtins" });
type VmModule = typeof import("node:vm");

function vmModule(): VmModule {
  const internal = {
    native: { evalScript: (code: string) => runInThisContext(code) },
    prepareText: (code: string) => code,
    builtinFactories: {} as Record<string, () => unknown>,
    require(name: string) {
      if (name === "node_vm") return runtimeModule(name, internal);
      if (name === "unsupported") return runtimeModule(name);
      if (name === "function") return { NativeFunction: Function };
      throw new Error(`Unexpected eager builtin: ${name}`);
    },
  };
  installBuiltins(internal);
  return internal.builtinFactories["node:vm"]!() as VmModule;
}

function withoutGlobals<T>(names: string[], callback: () => T): T {
  const descriptors = names.map(name => Object.getOwnPropertyDescriptor(globalThis, name));
  const clear = () => { for (const name of names) delete (globalThis as Record<string, unknown>)[name]; };
  clear();
  try {
    return callback();
  } finally {
    clear();
    for (const [index, descriptor] of descriptors.entries()) if (descriptor) Object.defineProperty(globalThis, names[index]!, descriptor);
  }
}

function withoutSentinel<T>(callback: () => T): T {
  return withoutGlobals(["__vmContextSentinel"], callback);
}

describe("VM context global binding", () => {
  test("writes through globalThis to the reusable context without outer pollution", () => {
    withoutSentinel(() => {
      const vm = vmModule();
      const context: Record<string, unknown> = vm.createContext({});
      const result = vm.runInContext("globalThis.__vmContextSentinel = 41", context);
      expect(result).toBe(41);
      expect(context.__vmContextSentinel).toBe(41);
      expect((globalThis as Record<string, unknown>).__vmContextSentinel).toBeUndefined();
      const descriptor = Object.getOwnPropertyDescriptor(context, "globalThis");
      expect(descriptor).toMatchObject({ value: context, writable: true, enumerable: false, configurable: true });
      expect(Object.keys(context)).toEqual(["__vmContextSentinel"]);

      expect(vm.runInNewContext("globalThis.__vmContextSentinel += 1; globalThis.__vmContextSentinel", context)).toBe(42);
      expect(context.__vmContextSentinel).toBe(42);
      expect(Object.getOwnPropertyDescriptor(context, "globalThis")).toEqual(descriptor);
      expect((globalThis as Record<string, unknown>).__vmContextSentinel).toBeUndefined();
    });
  });

  test("preserves caller-provided data and accessor descriptors", () => {
    withoutSentinel(() => {
      const vm = vmModule();
      const customGlobal: Record<string, unknown> = { marker: 7 };
      const dataContext = { globalThis: customGlobal };
      const dataDescriptor = Object.getOwnPropertyDescriptor(dataContext, "globalThis");
      expect(vm.runInNewContext("globalThis.__vmContextSentinel = globalThis.marker", dataContext)).toBe(7);
      expect(customGlobal).toEqual({ marker: 7, __vmContextSentinel: 7 });
      expect(Object.getOwnPropertyDescriptor(dataContext, "globalThis")).toEqual(dataDescriptor);

      const inheritedContext = Object.create(dataContext);
      expect(vm.runInNewContext("globalThis.marker", inheritedContext)).toBe(7);
      expect(Object.hasOwn(inheritedContext, "globalThis")).toBe(false);
      expect(Object.getOwnPropertyDescriptor(dataContext, "globalThis")).toEqual(dataDescriptor);

      let reads = 0;
      const accessorContext = {};
      Object.defineProperty(accessorContext, "globalThis", {
        get() { reads++; return customGlobal; },
        enumerable: false,
        configurable: false,
      });
      const accessorDescriptor = Object.getOwnPropertyDescriptor(accessorContext, "globalThis");
      expect(vm.runInNewContext("globalThis.marker", accessorContext)).toBe(7);
      expect(reads).toBe(1);
      expect(Object.getOwnPropertyDescriptor(accessorContext, "globalThis")).toEqual(accessorDescriptor);
      expect((globalThis as Record<string, unknown>).__vmContextSentinel).toBeUndefined();
    });
  });

  test("does not redefine bindings on frozen contexts", () => {
    const vm = vmModule();
    const customGlobal = { marker: 9 };
    const bound = Object.freeze({ globalThis: customGlobal });
    const boundDescriptor = Object.getOwnPropertyDescriptor(bound, "globalThis");
    expect(vm.runInNewContext("globalThis.marker", bound)).toBe(9);
    expect(Object.getOwnPropertyDescriptor(bound, "globalThis")).toEqual(boundDescriptor);

    const unbound = Object.freeze({ marker: 11 });
    expect(vm.runInNewContext("marker", unbound)).toBe(11);
    expect(Object.getOwnPropertyDescriptor(unbound, "globalThis")).toBeUndefined();
    expect(Object.isFrozen(unbound)).toBe(true);
  });

  test("keeps prototype-spelled shorthand keys as own data properties", () => {
    const vm = vmModule();
    const value = { marker: 1 };
    const context: Record<string, unknown> = {};
    Object.defineProperty(context, "__proto__", { value, writable: true, enumerable: true, configurable: true });
    for (const source of ["({__proto__})", String.raw`({\u005f_proto__})`]) {
      const result: unknown = vm.runInNewContext(source, context);
      if (result === null || typeof result !== "object") throw new Error("Expected a context object result");
      expect(Object.getPrototypeOf(result)).toBe(Object.prototype);
      expect(Object.getOwnPropertyDescriptor(result, "__proto__")).toEqual({ value, writable: true, enumerable: true, configurable: true });
    }
  });

  test("keeps the existing fallback-global partial realm", () => {
    const vm = vmModule();
    const context = {};
    expect(vm.runInNewContext("Math === globalThis.Math", context)).toBe(false);
    expect(vm.runInNewContext("Math.max(3, 8)", context)).toBe(8);
    expect(vm.isContext(context)).toBe(true);
  });
});

describe("VM context evaluation", () => {
  test("writes Next manifests through the supplied globalThis and process.env", () => {
    withoutGlobals(["__RSC_MANIFEST"], () => {
      const vm = vmModule();
      const context: Record<string, unknown> = { process: { env: { X: "from context" } } };
      const source = "globalThis.__RSC_MANIFEST=(globalThis.__RSC_MANIFEST||{});globalThis.__RSC_MANIFEST[\"/p\"]={a:process.env.X}";
      expect(vm.runInNewContext(source, context)).toEqual({ a: "from context" });
      expect(context.__RSC_MANIFEST).toEqual({ "/p": { a: "from context" } });
      expect("__RSC_MANIFEST" in globalThis).toBe(false);
    });
  });

  test("returns webpack's magic comment object", () => {
    const vm = vmModule();
    expect(vm.runInContext("(function(){return {webpackMode:\"eager\"};})()", vm.createContext(undefined))).toEqual({ webpackMode: "eager" });
  });

  test("looks names up live, also from closures that outlive the call", () => {
    const vm = vmModule();
    const context: Record<string, unknown> = {};
    expect(vm.runInNewContext("globalThis.added = 1; added", context)).toBe(1);
    const read = vm.runInNewContext("(() => late)", context) as () => unknown;
    expect(() => read()).toThrow(ReferenceError);
    context.late = 5;
    expect(read()).toBe(5);
    expect(vm.runInNewContext("typeof window", context)).toBe("undefined");
  });

  test("keeps lexical, destructured, function and CommonJS bindings straight", () => {
    const vm = vmModule();
    expect(vm.runInNewContext("let x = 1; x", { x: 9 })).toBe(1);
    expect(vm.runInNewContext("const {a, b: [c]} = o; a + c + d", { o: { a: 1, b: [2] }, d: 3, a: 100, c: 200 })).toBe(6);
    const context = { module: {} as Record<string, unknown>, exports: { value: 1 }, require: 2 };
    expect(vm.runInNewContext("module.exports = exports.value + require", context)).toBe(3);
    expect(context.module.exports).toBe(3);
    expect(vm.runInNewContext("var exports = 1; exports", context)).toBe(1);
  });

  test("handles escaped and Unicode names and keeps the scope parameter hygienic", () => {
    const vm = vmModule();
    expect(vm.runInNewContext("\\u0078 + \\u{79}", { x: 1, y: 2 })).toBe(3);
    expect(vm.runInNewContext("ünï + ({ü})", { ünï: 1, ü: 2 })).toBe("1[object Object]");
    expect(vm.runInNewContext("var __bunwasm_vm = 1; function f(__bunwasm_vm1_typeof) {} x", { x: 3 })).toBe(3);
  });

  test("propagates the original thrown objects", () => {
    const vm = vmModule();
    const error = new Error("boom");
    expect(() => vm.runInNewContext("boom()", { boom() { throw error; } })).toThrow(error);
    const getter = { get trap(): never { throw error; } };
    let caught: unknown;
    try { vm.runInNewContext("trap", getter); } catch (thrown) { caught = thrown; }
    expect(caught).toBe(error);
  });

  test("writes bindings like with: silent in sloppy code, TypeError in strict code", () => {
    const vm = vmModule();
    const context = { marker: 1 };
    expect(vm.runInNewContext("marker = 12", context)).toBe(12);
    expect(context.marker).toBe(12);
    const frozen = Object.freeze({ marker: 1 });
    expect(vm.runInNewContext("marker = 12", frozen)).toBe(12);
    expect(() => vm.runInNewContext("\"use strict\"; marker = 12", frozen)).toThrow(TypeError);
    expect(frozen.marker).toBe(1);
  });

  test("rejects syntax before reading the context", () => {
    const vm = vmModule();
    let reads = 0;
    const context = { get x() { reads++; return 1; } };
    expect(() => vm.runInNewContext("x +", context)).toThrow(SyntaxError);
    expect(() => vm.runInNewContext("import x from \"y\"", context)).toThrow(SyntaxError);
    expect(() => vm.runInNewContext("return 1", context)).toThrow(SyntaxError);
    expect(reads).toBe(0);
  });

  test("rejects strict-mode early errors before reading context properties", () => {
    const vm = vmModule();
    let reads = 0;
    const context = Object.defineProperties({}, Object.fromEntries(["implements", "x", "eval", "f", "arguments"].map(name => [name, {
      get() { reads++; return 1; }, configurable: true,
    }])));
    for (const source of ["\"use strict\"; implements", "\"use strict\"; delete x", "\"use strict\"; eval = f", "\"use strict\"; arguments++", "class C { m() { return implements } }; new C().m()"]) {
      expect(() => vm.runInNewContext(source, context)).toThrow(SyntaxError);
    }
    expect(reads).toBe(0);
    expect(vm.runInNewContext("implements", { implements: 7 })).toBe(7);
  });

  test("keeps constant reassignment as a runtime error", () => {
    const vm = vmModule();
    let reads = 0;
    const context = { get z() { reads++; return 1; } };
    expect(() => vm.runInNewContext("const k = 1; k = 2; z", context)).toThrow(TypeError);
    expect(reads).toBe(0);
  });

  test("direct eval retains the receiver, statement completion and strict assignment errors", () => {
    const vm = vmModule();
    const receiver = { whoami(this: unknown) { return this; } };
    expect(vm.runInNewContext("whoami()", receiver)).toBe(receiver);
    expect(vm.runInNewContext("if (a) { 1 }", { a: true })).toBe(1);
    expect(() => vm.runInNewContext('"use strict"; missingAssignment = 1', {})).toThrow(ReferenceError);
  });
});

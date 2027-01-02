// The parts of `process` that few programs use, after Bun's src/jsc/bindings/BunProcess.cpp, and
// what `import … from "node:process"` can name. `process.ts` loads them on first use.
(function (internal: BunWasm.Internal) {
  "use strict";
  type Refable = Record<PropertyKey, unknown> | null | undefined;
  type RefMethod = "ref" | "unref";
  const PORT = { Default: 9229, Any: 0, Least: 1024, Most: 65535 } as const;
  const emitterPrototype = internal.require("events").prototype as object;
  /** An emitter's own fields that Bun's `process` does not show. */
  const EMITTER_FIELDS: ReadonlySet<string> = new Set(["_events", "_maxListeners"]);
  let debugPort: number = PORT.Default;

  function assert(value: unknown, message?: unknown) {
    if (value) return;
    throw Object.assign(new Error(message ? String(message) : "assertion error"), { code: "ERR_ASSERTION" });
  }

  /** Node's: the object's own `nodejs.ref` or `nodejs.unref` first, and nothing for what has neither. */
  function callRef(value: Refable, method: RefMethod) {
    if (value === null || value === undefined) return;
    const found = value[Symbol.for(`nodejs.${method}`)] ?? value[method];
    if (typeof found === "function") Reflect.apply(found, value, []);
  }

  function setDebugPort(value: unknown) {
    const port = Number(value) | 0;
    const isUsable = port === PORT.Any || (port >= PORT.Least && port <= PORT.Most);
    if (!isUsable) throw Object.assign(new RangeError("process.debugPort must be 0 or in range 1024 to 65535"), { code: "ERR_OUT_OF_RANGE" });
    debugPort = port;
  }

  function inheritedMethods(process: object): string[] {
    return Object.getOwnPropertyNames(emitterPrototype).filter(name => {
      const isMethod = name !== "constructor" && !name.startsWith("_") && !Object.hasOwn(process, name);
      return isMethod && typeof (emitterPrototype as Record<string, unknown>)[name] === "function";
    });
  }

  /**
   * The object whose keys are the named exports of node:process: the members of `process`, and the
   * methods that it inherits from EventEmitter, bound to it.
   */
  function importView(process: Record<string, unknown>): object {
    const view: Record<string, unknown> = Object.create(null);
    for (const name of Object.keys(process).filter(key => !EMITTER_FIELDS.has(key)).concat("constructor")) {
      Object.defineProperty(view, name, { get: () => process[name], enumerable: true });
    }
    for (const name of inheritedMethods(process)) view[name] = (process[name] as Function).bind(process);
    return view;
  }

  return { assert, callRef, debugPort: () => debugPort, setDebugPort, importView };
})

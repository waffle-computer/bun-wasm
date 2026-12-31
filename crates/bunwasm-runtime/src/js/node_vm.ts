// node:vm. Code of a context sees the context's properties first and then this realm's globals: a page
// has no second realm in its Worker. For the same reason there are no vm modules.
(function (internal: BunWasm.Internal) {
  "use strict";
  type Options = { filename?: string; cachedData?: unknown; produceCachedData?: boolean } | string | undefined;
  type Context = Record<string, unknown>;
  type Evaluate = (evaluate: (code: string) => unknown, code: string) => unknown;
  const { native } = internal;
  const DEFAULT_FILENAME = "evalmachine.<anonymous>";
  const NO_MODULES = "a browser links no module graph that a program makes";
  const SOURCE_MAP = /\/\/[#@] sourceMappingURL=(\S+)\s*$/;
  const checks = () => internal.require("node_checks");
  const constants = Object.assign(Object.create(null), {
    USE_MAIN_CONTEXT_DEFAULT_LOADER: Symbol("vm_use_main_context_default_loader"),
    DONT_CONTEXTIFY: Symbol("vm_dont_contextify"),
  });

  const PARSED = Symbol("parsed");
  const HASHBANG = /^#!.*/;
  const STRICT = /^\s*(["'])use strict\1/;

  /**
   * Throws the SyntaxError of a script that does not parse, and runs nothing of it. The engine parses
   * the whole text before its first statement, which throws. Direct eval keeps the declarations away
   * from the globals, and an arrow function has no `return` or `new.target` to lend.
   */
  function checkSyntax(text: string, filename: string) {
    const evaluate = native.evalScript("(__parsed, __code) => { eval(__code); }", filename) as unknown as (parsed: symbol, code: string) => void;
    try {
      evaluate(PARSED, `${STRICT.test(text) ? "'use strict';" : ""}throw __parsed;${text.replace(HASHBANG, "")}`);
    } catch (error) {
      if (error !== PARSED) throw error;
    }
  }

  class Script {
    /** The code as the engine takes it. */
    #text: string;
    code: string;
    filename: string;
    // The browser keeps its compiled code to itself: it makes none for a program, and takes none.
    declare cachedDataProduced?: boolean;
    declare cachedDataRejected?: boolean;
    declare sourceMapURL?: string;
    constructor(code: unknown, options: Options = {}) {
      this.code = String(code);
      if (typeof options === "object") {
        const { cachedData, produceCachedData } = options;
        if (cachedData !== undefined && !ArrayBuffer.isView(cachedData)) {
          throw checks().error("ERR_INVALID_ARG_TYPE", "TypeError", "options.cachedData", ["Buffer", "TypedArray", "DataView"], cachedData);
        }
        if (cachedData !== undefined) this.cachedDataRejected = true;
        if (produceCachedData) this.cachedDataProduced = false;
      }
      this.sourceMapURL = SOURCE_MAP.exec(this.code)?.[1];
      this.filename = typeof options === "string" ? options : options.filename || DEFAULT_FILENAME;
      this.#text = internal.prepareText(this.code, "script", "vm-script", this.filename);
      checkSyntax(this.#text, this.filename);
    }
    createCachedData(): never {
      throw internal.require("unsupported").error("vm.Script#createCachedData", "a browser keeps its compiled code to itself");
    }
    runInThisContext() {
      return native.evalScript(this.#text, this.filename);
    }
    runInContext(context: Context) {
      return runWith(this.code, context, this.filename);
    }
    runInNewContext(context?: Context) {
      return runWith(this.code, createContext(context), this.filename);
    }
  }

  // Look up globals on the context object first, then in this realm.
  function runWith(code: string, context: Context, filename: string) {
    if (!("globalThis" in context) && Object.isExtensible(context)) {
      Object.defineProperty(context, "globalThis", { value: context, writable: true, configurable: true });
    }
    // Resolve the evaluator outside the context. A property named eval must
    // not intercept the call before the browser parses the script.
    const bind = native.evalScript("(function (__ctx) { with (__ctx) { return function (eval, __code) { return eval(__code); }; } })", filename) as (context: Context) => Evaluate;
    // oxlint-disable-next-line no-eval -- Direct eval must close over the supplied context and use the realm evaluator.
    return bind(context)(eval, internal.prepareText(code, "eval", "vm-context", filename));
  }

  function createContext(context: Context | symbol = {}): Context {
    return context === constants.DONT_CONTEXTIFY ? {} : context as Context;
  }

  function compileFunction(code: string, params: readonly string[] = [], options: { filename?: string } = {}) {
    const source = `(function (${params.join(", ")}) {\n${code}\n})`;
    return native.evalScript(internal.prepareText(source, "wrapper", "vm-compileFunction", options.filename), options.filename ?? "");
  }

  let warned = false;
  function measureMemory(options: unknown = {}) {
    if (!warned) globalThis.process.emitWarning?.("vm.measureMemory is an experimental feature and might change at any time", "ExperimentalWarning");
    warned = true;
    checks().validateObject(options, "options");
    const { mode = "summary", execution = "default" } = options as { mode?: string; execution?: string };
    checks().validateOneOf(mode, "options.mode", ["summary", "detailed"]);
    checks().validateOneOf(execution, "options.execution", ["default", "eager"]);
    // Nothing here counts by context, and nothing in JavaScriptCore does: the whole process, as in Bun.
    const size = native.linearMemoryBytes();
    const measured = () => ({ jsMemoryEstimate: size, jsMemoryRange: [size, size] });
    const total = { total: measured() };
    return Promise.resolve(mode === "detailed" ? { ...total, current: measured(), other: [] } : total);
  }

  const { error } = internal.require("unsupported");
  class Module {
    constructor() {
      if (new.target === Module) throw new TypeError("Module is not a constructor");
      throw error(`vm.${new.target.name}`, NO_MODULES);
    }
  }
  class SourceTextModule extends Module {}
  class SyntheticModule extends Module {}

  return {
    createContext,
    runInContext: (code: unknown, context: Context, options?: Options) => new Script(code, options).runInContext(context),
    runInNewContext: (code: unknown, context?: Context, options?: Options) => new Script(code, options).runInNewContext(context),
    runInThisContext: (code: unknown, options?: Options) => new Script(code, options).runInThisContext(),
    isContext: (value: unknown) => value !== null && typeof value === "object",
    compileFunction,
    measureMemory,
    Script,
    Module,
    SourceTextModule,
    SyntheticModule,
    createScript: (code: unknown, options?: Options) => new Script(code, options),
    constants,
  };
})

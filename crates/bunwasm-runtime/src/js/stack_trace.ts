(function (internal: BunWasm.Internal) {
  "use strict";
  const NativeError = Error;
  const capture = Error.captureStackTrace;
  const defaultPrepare = Error.prepareStackTrace;
  const formatted = new WeakMap<object, unknown>();
  let formatting = false;
  type NullPrototypeDescriptor = PropertyDescriptor & { __proto__: null };
  function nullPrototypeDescriptor(descriptor: NullPrototypeDescriptor): PropertyDescriptor {
    return descriptor;
  }

  function store(target: object, value: unknown) {
    formatted.set(target, value);
    if (formatting) return value;
    const own = Object.getOwnPropertyDescriptor(target, "stack");
    if (own ? own.configurable : Object.isExtensible(target)) {
      Object.defineProperty(target, "stack", nullPrototypeDescriptor({ __proto__: null, value, writable: true, configurable: true, enumerable: false }));
    }
    return value;
  }

  function validateCaptureTarget(target: object) {
    if (!Object.isExtensible(target)) throw new TypeError("Cannot capture stack on a non-extensible target");
    if (Object.getOwnPropertyDescriptor(target, "stack")?.configurable === false) {
      throw new TypeError("Cannot redefine non-configurable stack");
    }
  }

  const methods = {
    getThis() { return undefined; },
    getTypeName() { return null; },
    getMethodName() { return null; },
    getScriptNameOrSourceURL(this: BunWasm.StackCallSite) { return this.getFileName(); },
    isEval(this: BunWasm.StackCallSite) { return /^(?:<input>|<eval>)$/.test(this.getFileName()); },
    getEvalOrigin() { return undefined; },
    // Bun answers from the callee and the frame's strictness: a sloppy function call is not
    // top-level. Neither engine's frames here carry strictness, so only program code (no
    // function name) is top-level; a strict function frame, which Bun calls top-level, reads false.
    isToplevel(this: BunWasm.StackCallSite) { return !this.getFunctionName(); },
    // Neither engine reports Promise.all/any combinator frames.
    isPromiseAll() { return false; },
    getPromiseIndex() { return null; },
  } satisfies ThisType<BunWasm.StackCallSite>;

  class CallSite {
    declare isToplevel: typeof methods.isToplevel;
    declare isPromiseAll: typeof methods.isPromiseAll;
    declare getPromiseIndex: typeof methods.getPromiseIndex;
    #frame: BunWasm.StackFrame;
    constructor(frame: BunWasm.StackFrame) { this.#frame = frame; internal.mappedCallSites.add(this); }
    getFileName() { return this.#frame.file; }
    getFunctionName() { return this.#frame.name || null; }
    getFunction() { return undefined; }
    getLineNumber() { return this.#frame.line; }
    getColumnNumber() { return this.#frame.column; }
    toString() { return internal.formatCallSite(this, false, this.#frame.anonymousFunction === true); }
    isNative() { return false; }
    isConstructor() { return this.#frame.name.startsWith("new "); }
    // Browsers spell async frames with either a space or an asterisk.
    isAsync() { return /^async[ *]/.test(this.#frame.name); }
  }
  internal.defineHidden(CallSite.prototype, methods);

  function callSites(target: object, raw: unknown) {
    return internal.require("inspect").parseStack(raw).slice(0, internal.programStackLimit(target)).map(frame => new CallSite(frame));
  }

  // The text that Bun gives, as `Error.prepareStackTrace` of bootstrap.js makes it from V8's sites.
  function defaultText(target: object, raw: unknown) {
    const lines = (sites: CallSite[], keepIdentity: boolean) => sites.map(site => `    at ${internal.formatCallSite(site, keepIdentity)}`);
    const sites = callSites(target, raw);
    if (internal.hotRun) internal.hotErrorStacks.set(target, lines(sites, true).join("\n"));
    return [internal.stackHeader(target)].concat(lines(sites, false)).join("\n");
  }

  // As in Bun, only a value on the realm's own Error counts. A getter there isn't called.
  function programPrepare(): unknown {
    return Object.getOwnPropertyDescriptor(NativeError, "prepareStackTrace")?.value;
  }

  function formatStack(target: object, raw: unknown) {
    if (formatted.has(target)) return formatted.get(target);
    const prepare = programPrepare();
    if (formatting || typeof prepare !== "function" || prepare === defaultPrepare) return store(target, defaultText(target, raw));
    formatting = true;
    let value;
    try {
      value = Reflect.apply(prepare, NativeError, [target, callSites(target, raw)]);
    } finally {
      formatting = false;
    }
    return store(target, value);
  }

  // Firefox gives every error its text through this accessor, so it can be Bun's text, or what the
  // program's own Error.prepareStackTrace makes. WebKit writes the text into each error by itself.
  function replaceStackAccessor(accessor: PropertyDescriptor | undefined) {
    const read = accessor?.get;
    if (!read || !accessor.configurable) return;
    Object.defineProperty(Error.prototype, "stack", {
      ...accessor,
      get(this: object) {
        const raw: unknown = Reflect.apply(read, this, []);
        return typeof raw === "string" ? formatStack(this, raw) : raw;
      },
    });
    internal.formatsEveryStack = true;
  }

  // Firefox has an error of its own for a full stack and for a string that is too long. In Bun both
  // are a RangeError, and programs look for that. Only the message stays Firefox's.
  function replaceInternalError() {
    const InternalError: unknown = Reflect.get(globalThis, "InternalError");
    if (typeof InternalError !== "function") return;
    Object.setPrototypeOf(InternalError.prototype, RangeError.prototype);
    internal.defineHidden(InternalError.prototype, { name: "RangeError", constructor: RangeError });
    Reflect.deleteProperty(globalThis, "InternalError");
  }
  replaceInternalError();

  if (internal.hasNativeStackTrace) {
    internal.require("host_call_sites");
  } else {
    replaceStackAccessor(Object.getOwnPropertyDescriptor(Error.prototype, "stack"));
    // WebKit stores its own text on the error. Map native module frames while
    // the worker that knows their source URLs and positions is still alive.
    if (!internal.formatsEveryStack) internal.mapUncaughtStack = error => {
      const raw = Object.getOwnPropertyDescriptor(error, "stack")?.value;
      if (typeof raw === "string" && raw.includes("@blob:")) store(error, defaultText(error, raw));
    };
    internal.defineHidden(Error, {
      captureStackTrace: function captureStackTrace(target: { stack?: unknown }, constructorOpt?: unknown) {
        validateCaptureTarget(target);
        capture(target, typeof constructorOpt === "function" ? constructorOpt : captureStackTrace);
        formatted.delete(target);
        const raw = target.stack;
        Object.defineProperty(target, "stack", nullPrototypeDescriptor({
          __proto__: null,
          configurable: true,
          enumerable: false,
          get() { return formatStack(this, raw); },
          set(value: unknown) { store(this, value); },
        }));
      },
    });
  }
  return {};
})

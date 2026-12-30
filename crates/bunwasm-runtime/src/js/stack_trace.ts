(function (internal: BunWasm.Internal) {
  "use strict";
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

  function formatStack(target: object, raw: unknown) {
    if (formatted.has(target)) return formatted.get(target);
    if (formatting) return store(target, raw);
    formatting = true;
    let value;
    try {
      const prepare = Error.prepareStackTrace;
      const custom = typeof prepare === "function" && prepare !== defaultPrepare;
      if (!custom) return store(target, raw);
      const sites = internal.require("inspect").parseStack(raw).map(frame => new CallSite(frame));
      value = Reflect.apply(prepare, Error, [target, sites]);
    } finally {
      formatting = false;
    }
    return store(target, value);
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

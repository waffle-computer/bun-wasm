(function (internal: BunWasm.Internal) {
  "use strict";
  const { Array, Error, Function, Map, Object, Proxy, RangeError, Reflect, Set, String, Symbol, TypeError, URIError } = internal.bunBuiltinGlobals;
  const native = internal.native;
  const names = native.bunBuiltinNames();
  const cache = new Map<number, unknown>();
  const loading = new Set<number>();
  // Bun's builtins reach Promise.resolve and then() under JSC's private names. No other engine has those, so
  // these two are the public methods.
  const privateNames = new Map<string, PropertyKey>([["resolve", "resolve"], ["then", "then"]]);
  const apply = Reflect.apply;
  const call = Function.prototype.call;
  const functionApply = Function.prototype.apply;
  const bind = Function.prototype.bind;
  const defineProperty = Object.defineProperty;

  function unsupported(what: string) {
    const error: Error & { code?: string } = new Error(`Bun builtin ${what} is not implemented in bun-wasm`);
    error.code = "ERR_BUN_BUILTIN_UNSUPPORTED";
    return error;
  }

  function privateName(name: string) {
    if (!privateNames.has(name)) privateNames.set(name, Symbol(name));
    return privateNames.get(name)!;
  }

  // Internal modules served by bun-wasm's own implementation, listed under "runtimeProvided"
  // in scripts/bun-builtins.json so the generator does not bundle Bun's copy.
  const fetchInternal = (name: string) => () => internal.require("bun_provided_internals")[name];
  const runtimeProvided: Record<string, () => unknown> = {
    "internal:abort_listener": fetchInternal("internal:abort_listener"),
    "internal:errors": fetchInternal("internal:errors"),
    "internal:fs/streams": () => internal.require("terminal_streams"),
    "internal:repl/node-shims": fetchInternal("internal:repl/node-shims"),
    "internal:streams/add-abort-signal": fetchInternal("internal:streams/add-abort-signal"),
    "internal:streams/destroy": fetchInternal("internal:streams/destroy"),
    "internal:streams/duplex": () => internal.builtin("node:stream").Duplex,
    "internal:streams/end-of-stream": fetchInternal("internal:streams/end-of-stream"),
    "internal:streams/readable": fetchInternal("internal:streams/readable"),
    "internal:streams/writable": fetchInternal("internal:streams/writable"),
    "internal:tls": fetchInternal("internal:tls"),
    "internal:util/inspect": fetchInternal("internal:util/inspect"),
    "internal:validators": fetchInternal("internal:validators"),
    "internal:webstreams_adapters": fetchInternal("internal:webstreams_adapters"),
  };

  // `$cpp` binding objects whose C++ only hands back the original web classes,
  // captured at bootstrap (a lazy global such as WebSocket is read on first use).
  const captured = internal.bunBuiltinGlobals;
  const webClass = (name: string) => Object.hasOwn(captured, name) ? captured[name] : (globalThis as Record<string, unknown>)[name];
  const webClasses = (names: readonly string[]) => () => names.map(webClass);
  /** ProcessBindingTTYWrap.cpp. `set_raw_mode` keeps what the terminal was, so a stream has no state for it. */
  const terminalFunctions = {
    isatty: native.isatty,
    rawModeStateSize: 0,
    setRawMode(fd: number, raw: boolean) {
      const result = native.terminalSetRawMode(fd, raw);
      return result < 0 ? -(internal.require("process_stdin").readError(result).errno ?? result) : 0;
    },
    getWindowSize(fd: number, size: number[]) {
      const found = native.terminalSize(fd);
      if (typeof found === "number") return false;
      [size[0], size[1]] = found;
      return true;
    },
  };
  const bindingHooks: Record<string, () => unknown> = {
    createBunTTYFunctions: () => terminalFunctions,
    createNodeFetchInternalBinding: webClasses(["Response", "Request", "Blob", "Headers", "FormData", "File"]),
    createUndiciInternalBinding: webClasses(["Response", "Request", "Headers", "FormData", "File", "URL", "AbortSignal", "URLSearchParams", "WebSocket", "CloseEvent", "ErrorEvent", "MessageEvent"]),
    js2native_wrap_jsFunctionBunStringWidth: () => Bun.stringWidth,
  };

  function requireBuiltin(id: string | number): unknown {
    if (typeof id === "string") id = names.indexOf(id);
    if (cache.has(id)) return cache.get(id);
    const name = names[id];
    if (!name) throw unsupported(`module ${id}`);
    if (loading.has(id)) throw unsupported(`circular initialization of ${name}`);
    const source = native.bunBuiltinSource(id);
    if (source === undefined) {
      if (name === "bun" || name.startsWith("node:") || name.startsWith("bun:")) return internal.builtin(name);
      const provided = runtimeProvided[name];
      if (provided) return provided();
      throw unsupported(`module ${name}`);
    }
    const factory = native.evalBuiltin(source, `bun-builtin:${name}`);
    loading.add(id);
    try {
      const exports = factory(intrinsics);
      cache.set(id, exports);
      return exports;
    } finally {
      loading.delete(id);
    }
  }

  const hooks: Record<PropertyKey, unknown> = {
    undefined,
    processBindingConstants: {
      get fs() { return internal.require("node_fs").fs.constants; },
    },
    getPrototypeOf: Object.getPrototypeOf,
    setPrototypeOf: Object.setPrototypeOf,
    getOwnPropertyDescriptor: Object.getOwnPropertyDescriptor,
    isCallable: (value: unknown) => typeof value === "function",
    isObject: (value: unknown) => value !== null && (typeof value === "object" || typeof value === "function"),
    isJSArray: Array.isArray,
    isArray: Array.isArray,
    isPromise: native.isPromise,
    isProxy: native.isProxy,
    isError: native.isError,
    newArrayWithSize: (length: number) => new Array(length),
    getByIdDirect: (object: object, key: PropertyKey) => Object.getOwnPropertyDescriptor(object, key)?.value,
    putByIdDirect(object: object, key: PropertyKey, value: unknown) {
      defineProperty(object, key, { value, writable: true, enumerable: true, configurable: true });
      return value;
    },
    putByIdDirectPrivate(object: object, key: string, value: unknown) {
      defineProperty(object, privateName(key), { value, writable: true, configurable: true });
      return value;
    },
    getByIdDirectPrivate: (object: Record<symbol, unknown>, key: string) => object[privateName(key) as symbol],
    privateName,
    /** `jsFunctionToClass` in ZigGlobalObject.cpp: a function takes the place of `class name extends base`. */
    toClass(target: object, name: string, base?: { prototype: object } | null) {
      const hidden = { writable: true, configurable: true };
      Object.setPrototypeOf(target, base ?? Function.prototype);
      const prototype = Object.create(base?.prototype ?? Object.prototype, { constructor: { value: target, ...hidden } });
      defineProperty(target, "prototype", { value: prototype, writable: true });
      defineProperty(target, "name", { value: name, ...hidden });
    },
    /**
     * Bun's builtin functions get their `prototype` at first use, from an accessor. Elsewhere a function has it from the
     * start and can't change it to an accessor, so the getter runs now and sets the value itself.
     */
    definePrototypeGetter(target: object, descriptor: { get(): object }) {
      descriptor.get.call(target);
      return target;
    },
    uncurry(fn: (...args: unknown[]) => unknown, operation: string) {
      if (operation === "call") return (...args: unknown[]) => apply(call, fn, args);
      if (operation === "apply") return (...args: unknown[]) => apply(functionApply, fn, args);
      return (...args: unknown[]) => apply(bind, fn, args);
    },
    internalModuleRegistry: cache,
    getInternalField: (registry: Map<number, unknown>, id: number) => registry.get(id),
    createInternalModuleById: requireBuiltin,
    lazy(id: number) {
      const symbol = native.bunBuiltinHookName(id);
      const message = `native hook ${id} (${symbol})`;
      if (Object.hasOwn(bindingHooks, symbol)) return bindingHooks[symbol]();
      if (!symbol.startsWith("js2native_wrap_")) throw unsupported(message);
      return function () { throw unsupported(message); };
    },
    makeTypeError: (message: string) => new TypeError(message),
    throwTypeError(message: string) { throw new TypeError(message); },
    throwRangeError(message: string) { throw new RangeError(message); },
    makeAbortError(message?: string, options?: ErrorOptions) {
      return internal.require("bun_builtin_errors").makeAbortError(message, options);
    },
    makeErrorWithCode(id: number, ...args: unknown[]) {
      const code = native.bunBuiltinErrorCode(id);
      if (code === "ERR_INVALID_URI") return Object.assign(new URIError("URI malformed"), { code });
      const variant = (id > 0 && native.bunBuiltinErrorCode(id - 1) === code ? 1 : 0) + (id > 1 && native.bunBuiltinErrorCode(id - 2) === code ? 1 : 0);
      const error = internal.require("bun_builtin_errors").makeBuiltinError(code, variant, args);
      if (error) return error;
      throw unsupported(`error constructor ${code}`);
    },
  };
  Object.assign(hooks, internal.bunBuiltinGlobals);
  const intrinsics = new Proxy(hooks, {
    get(target, name) {
      if (Object.hasOwn(target, name)) return target[name];
      throw unsupported(`intrinsic $${String(name)}`);
    },
  });
  return { require: requireBuiltin };
})

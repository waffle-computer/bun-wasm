(function (internal: BunWasm.Internal) {
  "use strict";
  const { Array, Error, Function, Map, Object, Proxy, RangeError, Reflect, Set, String, Symbol, SyntaxError, TypeError, URIError } = internal.bunBuiltinGlobals;
  const native = internal.native;
  const names = native.bunBuiltinNames();
  type ErrorRow = [code: string, constructor: string, name: string, template: string];
  // `$cpp` and `$rust` hooks are values; the others are functions, which may be missing until they are called.
  const isFunctionHook = (symbol: string) => symbol.startsWith("js2native_wrap_") || symbol.includes("js2native_bindgen_");
  const cache = new Map<number, unknown>();
  const loading = new Set<number>();
  const privateNames = new Map<string, symbol>();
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

  const kind = (value: unknown, check: BunWasm.KindCheck) => (internal.require("util").types as unknown as Record<BunWasm.KindCheck, (value: unknown) => boolean>)[check](value);

  function privateName(name: string) {
    if (!privateNames.has(name)) privateNames.set(name, Symbol(name));
    return privateNames.get(name)!;
  }

  // Internal modules served by bun-wasm's own implementation, listed under "runtimeProvided"
  // in scripts/bun-builtins.json so the generator does not bundle Bun's copy.
  const fetchInternal = (name: string) => () => internal.require("bun_provided_internals")[name];
  const runtimeProvided: Record<string, () => unknown> = {
    "internal:assert/utils": () => {
      internal.require("assert");
      return { innerOk: internal.innerOk };
    },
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
      return result < 0 ? -(internal.require("live_input").readError(result).errno ?? result) : 0;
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

  const constructors: Record<string, ErrorConstructor> = { Error, TypeError, RangeError, URIError, SyntaxError };

  /** Bun's error of a row in the generated table, with the message that ErrorCode.cpp makes for it. */
  function makeRow(row: ErrorRow | undefined, args: readonly unknown[]): Error {
    if (!row) throw unsupported("error constructor");
    const [code, constructor, name, template] = row;
    const make = (message: string, fields?: object) => {
      const error = new constructors[constructor](message);
      if (name !== constructor) defineProperty(error, "name", { value: name, writable: true, configurable: true });
      // As Node and Bun do: programs find the code in the text of the error, and its name stays that of the class.
      const text = `${name} [${code}]: ${message}`;
      defineProperty(error, "toString", { value: () => text, writable: true, configurable: true });
      return Object.assign(error, { code }, fields);
    };
    let next = 0;
    if (template !== "") return make(template.replaceAll("{}", () => String(args[next++])));
    const special = internal.require("bun_native_errors").maker(code);
    if (special) return special(args, make);
    return make(args[0] === undefined ? "" : String(args[0]));
  }

  const makeError = (code: string, constructor: string, ...args: unknown[]) => makeRow([code, constructor, constructor, ""], args);
  let nativeHook: ((symbol: string) => unknown) | undefined;
  function findHook(symbol: string): unknown {
    if (Object.hasOwn(bindingHooks, symbol)) return bindingHooks[symbol]();
    nativeHook ??= internal.require("bun_native_hooks")(makeError);
    return nativeHook(symbol);
  }

  /** `$asyncContext`, whose one internal field is the context that the engine carries. */
  const asyncContext = { get: () => native.getAsyncContext(), set: (_field: number, context: unknown) => native.setAsyncContext(context) };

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
    isMap: (value: unknown) => kind(value, "isMap"),
    isSet: (value: unknown) => kind(value, "isSet"),
    isRegExpObject: (value: unknown) => kind(value, "isRegExp"),
    isTypedArrayView: (value: unknown) => kind(value, "isTypedArray"),
    arrayPush: (array: unknown[], value: unknown) => array.push(value),
    putByValDirect(object: object, key: PropertyKey, value: unknown) {
      defineProperty(object, key, { value, writable: true, enumerable: true, configurable: true });
    },
    /** Makes a function into a class, as ZigGlobalObject.cpp's jsFunctionToClass. */
    toClass(target: Function, name: string, base?: Function | null) {
      const prototype = Object.create(base ? base.prototype : Object.prototype);
      defineProperty(prototype, "constructor", { value: target, writable: true, configurable: true });
      Object.setPrototypeOf(target, base ?? Function.prototype);
      // A function's `prototype` is not configurable, so only its value can change.
      defineProperty(target, "prototype", { value: prototype });
      defineProperty(target, "name", { value: name, writable: true, configurable: true });
    },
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
    asyncContext,
    getInternalField: (target: { get(field: number): unknown }, field: number) => target.get(field),
    putInternalField: (target: { set(field: number, value: unknown): unknown }, field: number, value: unknown) => void target.set(field, value),
    createInternalModuleById: requireBuiltin,
    lazy(id: number) {
      const symbol = native.bunBuiltinHookName(id);
      const found = findHook(symbol);
      if (found !== undefined) return found;
      const message = `native hook ${id} (${symbol})`;
      if (!isFunctionHook(symbol)) throw unsupported(message);
      return function () { throw unsupported(message); };
    },
    makeTypeError: (message: string) => new TypeError(message),
    throwTypeError(message: string) { throw new TypeError(message); },
    throwRangeError(message: string) { throw new RangeError(message); },
    makeAbortError(message?: string, options?: ErrorOptions) {
      return (internal.require("bun_provided_internals").makeAbortError as (message?: string, options?: ErrorOptions) => Error)(message, options);
    },
    makeErrorWithCode: (id: number, ...args: unknown[]) => makeRow(native.bunBuiltinError(id), args),
  };
  Object.assign(hooks, internal.bunBuiltinGlobals);
  const intrinsics = new Proxy(hooks, {
    get(target, name) {
      if (Object.hasOwn(target, name)) return target[name];
      throw unsupported(`intrinsic $${String(name)}`);
    },
  });
  return { require: requireBuiltin, error: makeError };
})

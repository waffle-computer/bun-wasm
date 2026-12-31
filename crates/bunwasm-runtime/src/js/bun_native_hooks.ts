// Bun's native functions that its own modules call with `$newCppFunction`, `$cpp`, `$bindgen` and
// `$newRustFunction`, by the name of the symbol (docs/bun-builtins.md). A hook that is not here
// throws when it is called. The validators are those of src/jsc/bindings/NodeValidator.cpp.
(function (internal: BunWasm.Internal) {
  "use strict";
  type Hook = (...args: never[]) => unknown;
  type Bound = number | null | undefined;

  /** Node's flags of validateObject (internal/validators.ts). */
  const ObjectFlag = { Nullable: 1, Array: 2, Function: 4 } as const;
  const Int32 = { Min: -2147483648, Max: 2147483647 } as const;
  const UINT32_MAX = 4294967295;
  const PORT_MAX = 65535;
  const HEX_BYTE = 2;
  /** How bundle-modules.ts writes the symbol of a function, of a bindgen function and of a C++ value. */
  const SYMBOL = /^(?:js2native_wrap_|JSC::JSValue::decode\(js2native_bindgen_|Bun::)(\w+)\)?$/;

  return function create(makeError: BunWasm.MakeBuiltinError) {
    const { native } = internal;
    const errors = () => internal.require("bun_native_errors");
    const invalidType = (name: unknown, expected: string, value: unknown) => makeError("ERR_INVALID_ARG_TYPE", "TypeError", name, expected, value);
    const outOfRange = (name: unknown, range: string, value: unknown) => makeError("ERR_OUT_OF_RANGE", "RangeError", name, range, value);
    const between = (min: number, max: number) => `>= ${min} && <= ${max}`;

    function invalidInstance(name: unknown, expected: string, value: unknown) {
      const kind = String(name).includes(".") ? "property" : "argument";
      return Object.assign(new TypeError(`The "${String(name)}" ${kind} must be an instance of ${expected}. Received ${errors().received(value)}`), { code: "ERR_INVALID_ARG_TYPE" });
    }

    function whole(value: unknown, name: unknown, min: number, max: number) {
      if (typeof value !== "number") throw invalidType(name, "number", value);
      if (!Number.isInteger(value)) throw outOfRange(name, "an integer", value);
      if (value < min || value > max) throw outOfRange(name, between(min, max), value);
    }

    function validateInteger(value: unknown, name: unknown, min: number = Number.MIN_SAFE_INTEGER, max: number = Number.MAX_SAFE_INTEGER) {
      whole(value, name, min, Math.max(min, max));
    }

    function numberRange(min: Bound, max: Bound): string {
      if (min != null && max != null) return between(min, max);
      return min != null ? `>= ${min}` : `<= ${max}`;
    }

    function validateNumber(value: unknown, name: unknown, min?: Bound, max?: Bound) {
      if (typeof value !== "number") throw invalidType(name, "number", value);
      if (min == null && max == null) return;
      const inside = !Number.isNaN(value) && (min == null || value >= min) && (max == null || value <= max);
      if (!inside) throw outOfRange(name, numberRange(min, max), value);
    }

    function validateFiniteNumber(value: unknown, name: unknown): boolean {
      if (value === undefined || Number.isNaN(value)) return false;
      if (Number.isFinite(value)) return true;
      validateNumber(value, name);
      throw outOfRange(name, "a finite number", value);
    }

    function checkRangesOrGetDefault(value: unknown, name: unknown, lower: number, upper: number, other: unknown) {
      if (!validateFiniteNumber(value, name)) return other;
      if (value as number < lower || value as number > upper) throw outOfRange(name, `>= ${lower} and <= ${upper}`, value);
      return value;
    }

    function validatePort(port: unknown, name: unknown = "Port", allowZero: unknown = true): number {
      const usable = typeof port === "number" || (typeof port === "string" && port.trim() !== "");
      const number = usable ? Number(port) : NaN;
      const least = allowZero ? 0 : 1;
      if (Number.isInteger(number) && number >= least && number <= PORT_MAX) return number;
      throw Object.assign(new RangeError(`${errors().shown(name)} should be ${allowZero ? ">=" : ">"} 0 and < 65536. Received ${errors().shown(port)}`), { code: "ERR_SOCKET_BAD_PORT" });
    }

    function validateAbortSignal(signal: unknown, name: unknown) {
      if (signal === undefined) return;
      const isObject = signal !== null && (typeof signal === "object" || typeof signal === "function");
      if (!isObject || !("aborted" in signal)) throw invalidType(name, "AbortSignal", signal);
    }

    function validateArray(value: unknown, name: unknown, minLength = 0) {
      if (!Array.isArray(value)) throw invalidInstance(name, "Array", value);
      if (value.length < minLength) throw makeError("ERR_INVALID_ARG_VALUE", "TypeError", name, value, `must be longer than ${minLength}`);
    }

    function validateUint32(value: unknown, name: unknown, positive?: unknown) {
      whole(value, name, positive ? 1 : 0, UINT32_MAX);
    }

    function validateEncoding(data: { length?: number; byteLength?: number } | string, encoding: unknown) {
      if (typeof encoding !== "string" || encoding.toLowerCase() !== "hex") return;
      const length = data instanceof ArrayBuffer ? data.byteLength : Number(data?.length ?? 0);
      if (length % HEX_BYTE !== 0) throw makeError("ERR_INVALID_ARG_VALUE", "TypeError", "encoding", encoding, `is invalid for data of length ${length}`);
    }

    function validateBuffer(value: unknown, name: unknown = "buffer") {
      if (value !== undefined && !ArrayBuffer.isView(value)) throw invalidInstance(name, "Buffer, TypedArray, or DataView", value);
    }

    function validateOneOf(value: unknown, name: unknown, values: readonly unknown[]) {
      if (!Array.isArray(values)) throw invalidType("values", "Array", values);
      if (values.some(allowed => Object.is(allowed, value))) return;
      const choices = values.map(allowed => typeof allowed === "string" ? `'${allowed}'` : errors().shown(allowed));
      throw makeError("ERR_INVALID_ARG_VALUE", "TypeError", name, value, `must be one of: ${choices.join(", ")}`);
    }

    function validateObject(value: unknown, name: unknown, flags = 0) {
      const isFunction = typeof value === "function";
      const allowed = (value === null && (flags & ObjectFlag.Nullable) !== 0)
        || (isFunction && (flags & ObjectFlag.Function) !== 0)
        || (Array.isArray(value) && (flags & ObjectFlag.Array) !== 0);
      if (allowed) return;
      if (value === null || isFunction || Array.isArray(value) || typeof value !== "object") throw invalidType(name, "object", value);
    }

    const validators = {
      jsFunction_validateInteger: validateInteger,
      jsFunction_validateNumber: validateNumber,
      jsFunction_validateFiniteNumber: validateFiniteNumber,
      jsFunction_checkRangesOrGetDefault: checkRangesOrGetDefault,
      jsFunction_validatePort: validatePort,
      jsFunction_validateAbortSignal: validateAbortSignal,
      jsFunction_validateArray: validateArray,
      // Bun's generator writes an underscore for each digit of a name.
      jsFunction_validateInt__: (value: unknown, name: unknown, min: number = Int32.Min, max: number = Int32.Max) => whole(value, name, min, max),
      jsFunction_validateUint__: validateUint32,
      jsFunction_validateEncoding: validateEncoding,
      jsFunction_validateBuffer: validateBuffer,
      jsFunction_validateOneOf: validateOneOf,
      jsFunction_validateObject: validateObject,
    };

    let histogramHooks: BunWasm.HistogramHooks | undefined;
    const histogram = () => histogramHooks ??= internal.require("histogram")(makeError);
    const histograms = {
      jsFunction_createHistogram: (lowest: number, highest: number, figures: number) => histogram().createHistogram(lowest, highest, figures),
      jsFunction_monitorEventLoopDelay: () => histogram().monitorEventLoopDelay(),
      jsFunction_enableEventLoopDelay: (target: object, resolution: number) => histogram().enableEventLoopDelay(target, resolution),
      jsFunction_disableEventLoopDelay: () => histogram().disableEventLoopDelay(),
    };

    // There is no Bun.ModuleGraph here, so no frame of one.
    const nothing = () => undefined;
    const functions: Record<string, Hook> = {
      ...validators as unknown as Record<string, Hook>,
      ...histograms as unknown as Record<string, Hook>,
      jsFunctionReportUncaughtException: internal.reportError as Hook,
      jsFunctionIsFrameOfStoppedModuleGraph: () => false,
      jsFunctionModuleGraphOfFrame: nothing,
      jsFunctionModuleGraphFrameOfFrame: nothing,
      Resolver_newResolver: () => internal.require("dns").resolver(),
      dns_internals_getRuntimeDefaultResultOrderOption: () => "verbatim",
      jest_fileGeneration: () => internal.require("bun_test").nodeTest.fileGeneration(),
      jest_nodeTestMarkResult: (todo: boolean, done: Function) => internal.require("bun_test").nodeTest.markResult(todo, done),
      jsFunctionIsError: native.isError as unknown as Hook,
    };

    // A browser says nothing of its collections, so a profile of them would claim that there were none.
    const { thrower } = internal.require("unsupported");
    const noProfile = thrower("v8.GCProfiler", "a browser does not report its garbage collections");
    const values: Record<string, () => unknown> = {
      createNodeV8Binding: () => ({
        isStringOneByteRepresentation(content: unknown) {
          if (typeof content !== "string") throw invalidType("content", "string", content);
          return !/[^\0-\xff]/.test(content);
        },
        startGCProfiler: noProfile, stopGCProfiler: noProfile, discardGCProfiler: nothing,
      }),
    };

    /** The value of a hook by the symbol of its native function, or undefined. */
    return function hook(symbol: string): unknown {
      const name = SYMBOL.exec(symbol)?.[1] ?? symbol;
      if (Object.hasOwn(values, name)) return values[name]();
      return Object.hasOwn(functions, name) ? functions[name] : undefined;
    };
  };
})

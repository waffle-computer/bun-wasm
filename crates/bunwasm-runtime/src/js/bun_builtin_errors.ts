// Errors that Bun's builtins make with $ERR_…, and some of their validators. The messages are ported from Bun's
// src/jsc/bindings/ErrorCode.cpp and NodeValidator.cpp. See docs/bun-patches/readline-input.md.
(function (internal: BunWasm.Internal) {
  "use strict";
  const TYPE_NAMES: readonly string[] = ["string", "function", "number", "object", "Function", "Object", "boolean", "bigint", "symbol"];
  const CLASS_NAME = /^[A-Z][a-zA-Z0-9]*$/;
  const Code = {
    ArgumentType: "ERR_INVALID_ARG_TYPE", ArgumentValue: "ERR_INVALID_ARG_VALUE", Range: "ERR_OUT_OF_RANGE",
    ReturnValue: "ERR_INVALID_RETURN_VALUE", State: "ERR_INVALID_STATE", Failed: "ERR_OPERATION_FAILED",
    Closed: "ERR_USE_AFTER_CLOSE", CursorPosition: "ERR_INVALID_CURSOR_POS", WriteAfterEnd: "ERR_STREAM_WRITE_AFTER_END",
  } as const;
  /** Which of the constructors that share a code. */
  const Variant = { Second: 1, Third: 2 } as const;

  function inspectArg(value: unknown): string {
    if (typeof value === "number" || typeof value === "boolean" || value === null || value === undefined) return String(value);
    return (internal.builtin("node:util") as { inspect(value: unknown): string }).inspect(value);
  }

  /** As Node and Bun do: programs find the code in the text of the error, and its name stays that of the class. */
  function coded(error: Error, code: string): Error {
    const text = `${error.name} [${code}]: ${error.message}`;
    Object.defineProperty(error, "toString", { value: () => text, writable: true, configurable: true });
    return Object.assign(error, { code });
  }

  function listOf(names: readonly string[]): string {
    if (names.length < 3) return names.join(" or ");
    return `${names.slice(0, -1).join(", ")}, or ${names.at(-1)}`;
  }
  const isUpper = (text: string): boolean => text.toLowerCase() !== text;

  /** One name is shown as a type, unless it is a phrase of several words. */
  function expectedName(name: string): string {
    const isPhrase = name.includes(" ") && !name.includes(", ") && !name.includes(" or ");
    if (!isPhrase) return `of type ${name}`;
    return isUpper(name) ? `an ${name}` : name;
  }
  function expectedOthers(names: readonly string[]): string {
    if (names.length > 1) return `one of ${listOf(names)}`;
    return isUpper(names[0]!) ? `an ${names[0]}` : names[0]!;
  }
  function expectedList(expected: readonly string[]): string {
    const isType = (name: string) => TYPE_NAMES.includes(name);
    const isClass = (name: string) => !isType(name) && CLASS_NAME.test(name);
    let types = expected.filter(isType).map(name => name.toLowerCase());
    const instances = expected.filter(isClass);
    const others = expected.filter(name => !isType(name) && !isClass(name));
    if (instances.length > 0 && types.includes("object")) {
      types = types.filter(name => name !== "object");
      instances.push("Object");
    }
    const parts: string[] = [];
    if (types.length > 0) parts.push(`${types.length > 1 ? "one of type" : "of type"} ${listOf(types)}`);
    if (instances.length > 0) parts.push(`an instance of ${listOf(instances)}`);
    if (others.length > 0) parts.push(expectedOthers(others));
    return parts.join(" or ");
  }
  function placeOf(name: unknown): string {
    const text = String(name);
    if (text.endsWith(" argument")) return text;
    return `"${text}" ${text.includes(".") ? "property" : "argument"}`;
  }

  function argumentType([name, expected, actual]: readonly unknown[]): Error {
    const wanted = Array.isArray(expected) ? expectedList(expected.map(String)) : expectedName(String(expected));
    return new TypeError(`The ${placeOf(name)} must be ${wanted}. Received ${internal.describe(actual)}`);
  }
  function argumentValue([name, value, reason = "is invalid"]: readonly unknown[], variant: number): Error {
    const kind = String(name).includes(".") ? "property" : "argument";
    const Class = variant === Variant.Second ? RangeError : TypeError;
    return new Class(`The ${kind} '${name}' ${reason}. Received ${inspectArg(value)}`);
  }
  function state([message]: readonly unknown[], variant: number): Error {
    const text = `Invalid state: ${String(message ?? "")}`;
    if (variant === Variant.Second) return new TypeError(text);
    return variant === Variant.Third ? new RangeError(text) : new Error(text);
  }
  const makers: Readonly<Record<string, (args: readonly unknown[], variant: number) => Error>> = {
    [Code.ArgumentType]: argumentType,
    [Code.ArgumentValue]: argumentValue,
    [Code.Range]: ([name, range, received]) => new RangeError(`The value of "${name}" is out of range. It must be ${range}. Received ${inspectArg(received)}`),
    [Code.ReturnValue]: ([input, name, value]) => new TypeError(`Expected ${input} to be returned from the "${name}" function but got ${internal.describe(value)}.`),
    [Code.State]: state,
    [Code.Failed]: ([message]) => new Error(`Operation failed: ${String(message ?? "")}`),
    [Code.Closed]: ([name]) => new Error(`${String(name)} was closed`),
    [Code.CursorPosition]: () => new TypeError("Cannot set cursor row without setting its column"),
    [Code.WriteAfterEnd]: () => new Error("write after end"),
  };
  function makeBuiltinError(code: string, variant: number, args: readonly unknown[]): Error | undefined {
    const make = Object.hasOwn(makers, code) ? makers[code] : undefined;
    return make && coded(make(args, variant), code);
  }
  function makeAbortError(message?: string, options?: ErrorOptions): Error {
    const error = new Error(message ?? "The operation was aborted", options);
    error.name = "AbortError";
    return Object.assign(error, { code: "ABORT_ERR" });
  }

  const refuse = (code: string, ...args: unknown[]): Error => makeBuiltinError(code, 0, args)!;
  function rangeOf(min?: number | null, max?: number | null): string {
    const parts: string[] = [];
    if (min != null) parts.push(`>= ${min}`);
    if (max != null) parts.push(`<= ${max}`);
    return parts.join(" && ");
  }
  const Limit = { Smallest: Number.MIN_SAFE_INTEGER, Largest: Number.MAX_SAFE_INTEGER, Uint32: 0xffffffff } as const;
  const typeValidator = (type: string) => (value: unknown, name: string) => {
    if (typeof value !== type) throw refuse(Code.ArgumentType, name, type, value);
  };
  function validateInteger(value: unknown, name: string, min: number = Limit.Smallest, max: number = Limit.Largest) {
    if (typeof value !== "number") throw refuse(Code.ArgumentType, name, "number", value);
    if (!Number.isInteger(value)) throw refuse(Code.Range, name, "an integer", value);
    if (value < min || value > max) throw refuse(Code.Range, name, rangeOf(min, max), value);
  }
  const validators = {
    validateString: typeValidator("string"),
    validateBoolean: typeValidator("boolean"),
    validateFunction: typeValidator("function"),
    validateInteger,
    validateUint32: (value: unknown, name: string, isPositive = false) => validateInteger(value, name, isPositive ? 1 : 0, Limit.Uint32),
    validateAbortSignal(signal: unknown, name: string) {
      if (signal === undefined) return;
      const isObject = signal !== null && (typeof signal === "object" || typeof signal === "function");
      if (!isObject || !("aborted" in signal)) throw refuse(Code.ArgumentType, name, "AbortSignal", signal);
    },
    validateArray(value: unknown, name: string, minLength = 0) {
      if (!Array.isArray(value)) throw refuse(Code.ArgumentType, name, ["Array"], value);
      if (value.length < minLength) throw refuse(Code.ArgumentValue, name, value, `must be longer than ${minLength}`);
    },
    validateNumber(value: unknown, name: string, min?: number | null, max?: number | null) {
      if (typeof value !== "number") throw refuse(Code.ArgumentType, name, "number", value);
      const isLimited = min != null || max != null;
      const isInside = value >= (min ?? -Infinity) && value <= (max ?? Infinity);
      if (isLimited && !isInside) throw refuse(Code.Range, name, rangeOf(min, max), value);
    },
  };
  return { makeAbortError, makeBuiltinError, validators };
})

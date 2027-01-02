// The errors behind Bun's `$ERR_*`, whose messages src/jsc/bindings/ErrorCode.cpp makes from more
// than text and arguments. bun_builtins.ts makes the others from the generated table
// (docs/bun-builtins.md).
(function (internal: BunWasm.Internal) {
  "use strict";
  type Coded = Error & { code?: string };
  type Make = (args: readonly unknown[], create: (message: string, fields?: object) => Coded) => Coded;

  const PRIMITIVES = new Set(["string", "function", "number", "object", "Function", "Object", "boolean", "bigint", "symbol"]);
  const CLASS_NAME = /^[A-Z][a-zA-Z0-9]*$/;
  /** Node separates the digits of whole numbers past this one. */
  const PLAIN_LIMIT = 2 ** 32;
  const NO_POSITION = -1;

  const list = (items: readonly string[]) => {
    if (items.length < 3) return items.join(" or ");
    return `${items.slice(0, -1).join(", ")}, or ${items[items.length - 1]}`;
  };
  const hasUpperCase = (text: string) => text.toLowerCase() !== text;
  const kindOf = (name: string) => name.includes(".") ? "property" : "argument";
  const received = (value: unknown) => internal.describeReceived(value, object => shown(object));

  function shown(value: unknown): string {
    if (typeof value === "string") return value;
    if (typeof value === "bigint" || typeof value === "number" || typeof value === "symbol") return String(value);
    return (internal.builtin("node:util") as { inspect(value: unknown): string }).inspect(value);
  }

  function quoted(value: unknown): string {
    if (typeof value !== "string") return shown(value);
    return (internal.builtin("node:util") as { inspect(value: unknown): string }).inspect(value);
  }

  function parameter(name: string): string {
    return name.endsWith(" argument") ? name : `"${name}" ${kindOf(name)}`;
  }

  /** What Bun writes for one expected type: a phrase like "Array of unique strings" is not a type name. */
  function phrase(expected: string): string {
    const isPhrase = expected.includes(" ") && !expected.includes(", ") && !expected.includes(" or ");
    if (!isPhrase) return `of type ${expected}`;
    return hasUpperCase(expected) ? `an ${expected}` : expected;
  }

  function otherTypes(others: readonly string[]): string {
    if (others.length > 1) return `one of ${list(others)}`;
    return hasUpperCase(others[0]) ? `an ${others[0]}` : others[0];
  }

  /** Node's grouping of a list of types: primitive types, classes, and the rest. */
  function grouped(expected: readonly unknown[]): string {
    const names = expected.map(String);
    let types = names.filter(name => PRIMITIVES.has(name)).map(name => name.toLowerCase());
    const instances = names.filter(name => !PRIMITIVES.has(name) && CLASS_NAME.test(name));
    const others = names.filter(name => !PRIMITIVES.has(name) && !CLASS_NAME.test(name));
    if (instances.length > 0 && types.includes("object")) {
      types = types.filter(name => name !== "object");
      instances.push("Object");
    }
    const parts: string[] = [];
    if (types.length > 0) parts.push(`${types.length > 1 ? "one of type" : "of type"} ${list(types)}`);
    if (instances.length > 0) parts.push(`an instance of ${list(instances)}`);
    if (others.length > 0) parts.push(otherTypes(others));
    return parts.join(" or ");
  }

  const separated = (digits: string) => digits.replace(/\B(?=(\d{3})+$)/g, "_");

  function receivedNumber(value: unknown): string {
    if (typeof value === "bigint") return `${value > PLAIN_LIMIT || value < -PLAIN_LIMIT ? separated(String(value)) : value}n`;
    if (typeof value !== "number") return shown(value);
    if (Object.is(value, -0)) return "-0";
    return Number.isInteger(value) && Math.abs(value) > PLAIN_LIMIT ? separated(String(value)) : String(value);
  }

  function missing(args: readonly unknown[]): string {
    if (args.length > 1) {
      const names = args.map(name => `"${String(name)}"`);
      if (names.length === 2) return `The ${names[0]} and ${names[1]} arguments must be specified`;
      return `The ${names.slice(0, -1).join(", ")}, and ${names[names.length - 1]} arguments must be specified`;
    }
    const names = Array.isArray(args[0]) ? args[0] as unknown[] : [args[0]];
    return `The ${names.map(name => `"${String(name)}"`).join(" or ")} argument must be specified`;
  }

  const invalidValue: Make = ([name, value, reason = "is invalid"], create) =>
    create(`The ${kindOf(String(name))} '${String(name)}' ${String(reason)}. Received ${quoted(value)}`);

  /** As Node and Bun do: programs find the code in the text of the error, and its name stays that of the class. */
  function coded<T extends Error>(error: T, code: string): T & { code: string } {
    const text = `${error.name} [${code}]: ${error.message}`;
    Object.defineProperty(error, "toString", { value: () => text, writable: true, configurable: true });
    return Object.assign(error, { code });
  }

  const makers: Record<string, Make> = {
    ERR_INVALID_ARG_TYPE: ([name, expected, value], create) => {
      const types = Array.isArray(expected) ? grouped(expected) : phrase(String(expected));
      return create(`The ${parameter(String(name))} must be ${types}. Received ${received(value)}`);
    },
    ERR_INVALID_ARG_VALUE: invalidValue,
    ERR_OUT_OF_RANGE: ([name, range, value], create) => create(`The value of "${String(name)}" is out of range. It must be ${String(range)}. Received ${receivedNumber(value)}`),
    ERR_INVALID_RETURN_VALUE: ([input, name, value], create) => create(`Expected ${String(input)} to be returned from the "${String(name)}" function but got ${received(value)}.`),
    ERR_INVALID_IP_ADDRESS: ([address], create) => create(`Invalid IP address: ${String(address)}`),
    ERR_INVALID_MIME_SYNTAX: ([part, input, position], create) => {
      const at = position === NO_POSITION ? "" : ` at ${Number(position) | 0}`;
      return create(`The MIME syntax for a ${String(part)} in "${String(input)}" is invalid${at}`);
    },
    ERR_INVALID_ADDRESS_FAMILY: ([family, host, port], create) => create(`Invalid address family: ${String(family)} ${String(host)}:${String(port)}`, { host, port }),
    ERR_OPERATION_FAILED: ([what], create) => create(`Operation failed: ${shown(what)}`),
    ERR_UNKNOWN_ENCODING: ([encoding], create) => create(`Unknown encoding: ${shown(encoding)}`),
    ERR_MISSING_ARGS: (args, create) => create(missing(args)),
    ERR_UNHANDLED_ERROR: ([value], create) => create(value === undefined ? "Unhandled error." : `Unhandled error. (${String(value)})`),
    ERR_BUFFER_OUT_OF_BOUNDS: ([name], create) => create(name === undefined ? "Attempt to access memory outside buffer bounds" : `"${String(name)}" is outside of buffer bounds`),
    ERR_TLS_CERT_ALTNAME_INVALID: ([reason, host, cert], create) => create(`Hostname/IP does not match certificate's altnames: ${String(reason)}`, { reason, host, cert }),
    ERR_INVALID_URL: ([input, base], create) => create("Invalid URL", base == null ? { input } : { input, base }),
    ERR_INVALID_CHAR: ([where, name], create) => create(`Invalid character in ${String(where)}${name === undefined ? "" : ` ["${String(name)}"]`}`),
    ERR_VM_MODULE_LINK_FAILURE: ([message, cause], create) => create(String(message), { cause }),
    ERR_SSL_NO_CIPHER_MATCH: (_args, create) => create("No cipher match", { reason: "no cipher match", library: "SSL routines" }),
    ERR_INSPECTOR_ALREADY_ACTIVATED: ([message], create) => create(typeof message === "string" ? message : "Inspector is already activated. Close it with inspector.close() before activating it again."),
  };

  /** Undefined for a code whose message is its first argument. */
  function maker(code: string): Make | undefined {
    return Object.hasOwn(makers, code) ? makers[code] : undefined;
  }

  return { coded, maker, received, quoted, shown };
})

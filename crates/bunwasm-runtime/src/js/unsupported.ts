// What Bun has and a browser cannot do: the names are here, so an import of one never ends a program,
// and a call says why it cannot work.
(function (_internal: BunWasm.Internal) {
  "use strict";
  const ERR_NOT_SUPPORTED_IN_WASM = "ERR_NOT_SUPPORTED_IN_WASM";

  function error(what: string, why: string): Error & { code: string } {
    return Object.assign(new Error(`${what} is not supported in bun-wasm: ${why}`), { code: ERR_NOT_SUPPORTED_IN_WASM });
  }

  /** A function, and a class, that throws. Its name is the last part of `what`. */
  function thrower(what: string, why: string): (...args: unknown[]) => never {
    const fail = function (): never { throw error(what, why); };
    Object.defineProperty(fail, "name", { value: what.slice(what.lastIndexOf(".") + 1) });
    return fail;
  }

  function throwers<Name extends string>(owner: string, why: string, names: readonly Name[]): Record<Name, (...args: unknown[]) => never> {
    return Object.fromEntries(names.map(name => [name, thrower(`${owner}.${name}`, why)])) as Record<Name, (...args: unknown[]) => never>;
  }

  /** An object of which only a use fails: a program may import it, look at it and pass it on, but no member can be read. */
  function unusable(what: string, why: string): object {
    const get = (_target: object, key: string | symbol) => {
      if (typeof key === "symbol" || key === "then" || key === "__esModule") return undefined;
      throw error(`${what}.${key}`, why);
    };
    return new Proxy({}, { get });
  }

  return { error, thrower, throwers, unusable };
})

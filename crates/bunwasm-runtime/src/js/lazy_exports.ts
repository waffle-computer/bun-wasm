// Exports of a module that load on first use, as the accessors of Bun's node:util do. A program can
// still assign over one.
(function (_internal: BunWasm.Internal) {
  "use strict";
  return function lazyExports<Target extends object>(target: Target, names: readonly string[], load: () => object): Target {
    for (const name of names) {
      Object.defineProperty(target, name, {
        get: () => (load() as Record<string, unknown>)[name],
        set(value: unknown) { Object.defineProperty(target, name, { value, writable: true, enumerable: true, configurable: true }); },
        enumerable: true,
        configurable: true,
      });
    }
    return target;
  };
})

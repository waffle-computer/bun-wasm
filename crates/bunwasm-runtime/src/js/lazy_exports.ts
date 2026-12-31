// Exports of a module that load on first use, as the accessors of Bun's node:util do. A program can
// still assign over one. An ES import of another name doesn't read them (bootstrap.js, builtinImport).
(function (internal: BunWasm.Internal) {
  "use strict";
  const lateExports = internal.lateExports ??= new WeakMap<object, Set<string>>();

  function readLate(target: object, names: readonly string[]) {
    const late = lateExports.get(target) ?? new Set<string>();
    for (const name of names) late.add(name);
    lateExports.set(target, late);
  }

  function lazyExports<Target extends object>(target: Target, names: readonly string[], load: () => object): Target {
    for (const name of names) {
      Object.defineProperty(target, name, {
        get: () => (load() as Record<string, unknown>)[name],
        set(value: unknown) { Object.defineProperty(target, name, { value, writable: true, enumerable: true, configurable: true }); },
        enumerable: true,
        configurable: true,
      });
    }
    readLate(target, names);
    return target;
  }

  return Object.assign(lazyExports, { readLate });
})

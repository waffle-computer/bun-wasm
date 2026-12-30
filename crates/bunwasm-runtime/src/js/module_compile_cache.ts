// module.enableCompileCache() and its companions, after Bun's functions of the same names
// (src/jsc/modules/NodeModuleModule.cpp and src/jsc/NodeCompileCache.rs). A page can't read the code that its
// browser has compiled, so there is nothing to keep in a folder. The answer is Node's for a folder that can't be used:
// no error, a status, and the reason.
(function (): BunWasm.ModuleCompileCache {
  "use strict";
  const compileCacheStatus = { FAILED: 0, ENABLED: 1, ALREADY_ENABLED: 2, DISABLED: 3 } as const;
  const isObject = (value: unknown): value is { readonly directory?: unknown } => typeof value === "object" && value !== null;

  function enableCompileCache(options?: unknown): BunWasm.CompileCacheResult {
    const directory = isObject(options) ? options.directory : options;
    if (directory !== undefined && typeof directory !== "string") {
      throw Object.assign(new TypeError("cacheDir should be a string"), { code: "ERR_INVALID_ARG_TYPE" });
    }
    if (process.env?.NODE_DISABLE_COMPILE_CACHE !== undefined) {
      return { status: compileCacheStatus.DISABLED, message: "Disabled by NODE_DISABLE_COMPILE_CACHE" };
    }
    return { status: compileCacheStatus.FAILED, message: "The browser keeps compiled code itself, and a program can't read it" };
  }

  return {
    enableCompileCache,
    getCompileCacheDir: () => undefined,
    flushCompileCache() {},
    constants: Object.assign(Object.create(null), { compileCacheStatus: Object.assign(Object.create(null), compileCacheStatus) }),
  };
})

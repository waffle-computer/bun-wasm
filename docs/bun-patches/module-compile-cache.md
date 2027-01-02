## Module compile cache

Class **Adapted implementation**. `crates/bunwasm-runtime/src/js/module_compile_cache.ts` gives `node:module` its
`enableCompileCache`, `getCompileCacheDir`, `flushCompileCache` and `constants.compileCacheStatus`.

- **Upstream:** Bun `f11d283c`, `src/jsc/modules/NodeModuleModule.cpp` (arguments, the error for a wrong one, the status numbers)
  and `src/jsc/NodeCompileCache.rs` (`NODE_DISABLE_COMPILE_CACHE`).
- **Changed:** it never turns the cache on. Upstream keeps JavaScriptCore's bytecode in a folder. Here the browser compiles
  the code and keeps the result where no program can read it. So the status is `FAILED` with a message, which is what Node
  and Bun answer for a folder that can't be used, and `getCompileCacheDir()` is `undefined`.
- **Why it exists:** programs turn the cache on in their first line, and an import of a name that a module doesn't have is
  a `SyntaxError` before anything runs.

`tests/fixtures/module-compile-cache` passes with Bun on Linux too.

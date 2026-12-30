## `process.getBuiltinModule`

Class **Adapted implementation**. `getBuiltinModule` in `crates/bunwasm-runtime/src/js/process.ts` asks the registry in
`bootstrap.js`.

- **Upstream:** Bun `f11d283c`, `Process_functionLoadBuiltinModule` in `src/jsc/bindings/BunProcess.cpp` and
  `resolveAndFetchBuiltinModule` in `src/jsc/bindings/ModuleLoader.cpp`.
- **Same as upstream:** the module that `require` gives, with or without `node:`. `undefined` for any other name. Something that
  isn't a string is `ERR_INVALID_ARG_TYPE`.
- **Changed:** the names are those of this runtime. `test` finds `node:test` here, as `require("test")` does; Bun wants the
  prefix. `bun:internal-for-testing` and `bun:wrap` are found too.
- **Why it exists:** programs ask this way for modules that may be missing, such as `node:sea`, and call it without a check.

`tests/fixtures/process-get-builtin-module` has the output of Bun on Linux.

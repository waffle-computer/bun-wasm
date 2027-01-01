## Native functions of Bun's own modules

Upstream: Bun `src/jsc/bindings/ErrorCode.cpp`, `ErrorCode.ts`, `NodeValidator.cpp` and the functions that its modules name with
`$newCppFunction`, `$cpp`, `$bindgen` and `$newRustFunction`, revision `a7733435cf40429e3b35c36072769df2052b80f1`.

`bun_native_hooks.ts` finds such a function by the name of its symbol. With it `internal:validators`, `node:test`,
`node:dns`, `node:readline`, `node:perf_hooks`, `node:diagnostics_channel`, `node:timers`, `node:domain`, `node:v8` and `node:inspector/promises` run as Bun ships them.
`bun_native_errors.ts` makes the messages that `ErrorCode.cpp` composes; the generated table has the others, with the
class and the name of each code. A hook that is not here throws `ERR_BUN_BUILTIN_UNSUPPORTED` when it is called.

`node_checks.ts` hands the validators and the errors to the runtime's own modules, so that both report a wrong argument
in the same words.

## Classification

| Patch or source | Class | Change |
| --- | --- | --- |
| [`crates/bunwasm-runtime/src/js/bun_native_hooks.ts`, `crates/bunwasm-runtime/src/js/bun_native_errors.ts`](#native-functions-of-buns-own-modules) | Port | Bun's native validators, errors and small functions in TypeScript. |
| [`crates/bunwasm-runtime/src/js/node_checks.ts`](#native-functions-of-buns-own-modules) | Host feature | The validators and errors for the runtime's own modules. |

[Ledger scope and pinned revisions](scope.md).

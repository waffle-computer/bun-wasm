## Names of node:util

Upstream: Bun `src/js/node/util.ts` and `src/js/internal/util/*`, `src/jsc/bindings/webcore/JSMIMEType.cpp` and
`JSMIMEParams.cpp`, and `src/runtime/node/node_util_binding.rs`, revision `a7733435cf40429e3b35c36072769df2052b80f1`.

`util.ts` keeps what most programs read. `util_extras.ts` has `aborted`, `getCallSites`, `getSystemErrorName`,
`getSystemErrorMap`, `getSystemErrorMessage`, `convertProcessSignalToExitCode`, `setTraceSigInt` and `_errnoException`,
and `mime_type.ts` has `MIMEType` and `MIMEParams`. They load with their first read: `lazy_exports.ts` defines each as an
accessor that a program can assign over, as the lazy exports of Bun's module are.

Local changes: the classes are TypeScript in place of C++, and the parser of a MIME type follows the C++ one step by
step, with its messages. `setTraceSigInt` checks its argument and changes nothing, since a page sends no SIGINT with a
native stack behind it. `isDeepStrictEqual` takes Bun's third argument, `skipPrototype`, which `assert.Assert` passes on.

`tests/fixtures/node-util-exports` runs the same on Linux.

## Classification

| Patch or source | Class | Change |
| --- | --- | --- |
| [`crates/bunwasm-runtime/src/js/util_extras.ts`, `crates/bunwasm-runtime/src/js/mime_type.ts`](#names-of-nodeutil) | Port | Bun's functions and MIME classes in TypeScript. |
| [`crates/bunwasm-runtime/src/js/lazy_exports.ts`](#names-of-nodeutil) | Host feature | Exports that load with their first read. |

[Ledger scope and pinned revisions](scope.md).

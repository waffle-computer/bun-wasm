## Small members of Bun and its modules

Upstream: Bun `src/runtime/api/BunObject.rs`, `src/runtime/webcore/prompt.rs`, `src/runtime/test_runner/expect*.rs`,
`src/jsc/modules/BunJSCModule.h`, `src/jsc/bindings/JSBundlerPlugin.cpp` and `src/js/bun/ffi.ts`, revision `a7733435cf40429e3b35c36072769df2052b80f1`.

- `bun_extras.ts`: `randomUUIDv5`, `readableStreamToFormData`, `allocUnsafe`, `indexOfLine`, the members of `Bun.unsafe` and `fetch.preconnect`.
- `bun_dialogs.ts`: the global `alert`, `confirm` and `prompt` on the terminal.
- `bun_expect_type.ts`: `expectTypeOf`, whose calls do nothing at run time.
- `bun_messages.ts`: `BuildMessage` and `ResolveMessage` for `instanceof`.
- `bun_jsc.ts`: `bun:jsc`. What asks JavaScriptCore throws, `describe` and `getProtectedObjects` too; hints to its compiler are taken.
- `node_ffi.ts`: `bun:ffi` with its types, whose uses throw.
- `web_extras.ts`: members of web classes that few programs call.
- `bun_unsupported.ts` and `unsupported.ts`: names that cannot work here. Each says why at its first use, so that an
  import of one ends no program and no call pretends to succeed. `bun.js` has the list of names; the modules load when
  a program reads one.

Local changes: `Bun.unsafe.gcAggressionLevel` refuses every level but the lowest, as the browser decides when to collect. `fetch.preconnect` checks its arguments and opens nothing, as a page has no such call. `prompt` reads its
line through the runtime's standard input.

These modules load after a program may have replaced globals, as a DOM for tests does. They take the web classes from
`internal.web`, so that an object of the runtime stays what it is.

`tests/fixtures/bun-small-members` and `tests/fixtures/replaced-web-globals` run the same on Linux; `tests/fixtures/unsupported-names-say-so` has a wanted output of its own.

## Classification

| Patch or source | Class | Change |
| --- | --- | --- |
| [`crates/bunwasm-runtime/src/js/bun_extras.ts`, `crates/bunwasm-runtime/src/js/bun_dialogs.ts`, `crates/bunwasm-runtime/src/js/bun_expect_type.ts`, `crates/bunwasm-runtime/src/js/bun_messages.ts`, `crates/bunwasm-runtime/src/js/web_extras.ts`](#small-members-of-bun-and-its-modules) | Port | Bun's small functions in TypeScript. |
| [`crates/bunwasm-runtime/src/js/bun_jsc.ts`, `crates/bunwasm-runtime/src/js/node_ffi.ts`, `crates/bunwasm-runtime/src/js/bun_unsupported.ts`, `crates/bunwasm-runtime/src/js/unsupported.ts`](#small-members-of-bun-and-its-modules) | Host feature | Names whose use says why they cannot work. |

[Ledger scope and pinned revisions](scope.md).

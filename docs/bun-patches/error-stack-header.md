# Error stack header

In Bun, `error.stack` starts with the error's `Name: message` line, then one
`    at …` line per frame. bun-wasm's default stacks held only frames in the browser,
and JavaScriptCore's held its own `name@file:line:column` text. The adapters below
are original bun-wasm code. They reproduce Bun 1.4.4's observed output and copy no
Bun, WebKit or V8 source.

| Source | Class | Change |
| --- | --- | --- |
| `crates/bunwasm-runtime/src/js/bootstrap.js`, `stackHeader` and `prepareStackTrace` | Host feature | Begin the default stack with the header and end it without a trailing newline. |
| `crates/bunwasm-runtime/src/js/stack_trace.ts`, `jscStack` and `jscFrameText` | Host feature | Rewrite JavaScriptCore's default text, at first access and after `Error.captureStackTrace`, as the header plus `    at` frames. |
| `crates/bunwasm-runtime/src/js/inspect.js`, `withoutHeader` and `frameText` | Host feature | Skip the header before parsing frames, and share the frame text of Bun's error printer. |
| `crates/bunwasm-runtime/src/js/console.ts`, `trace` | Host feature | Drop the header before the frames `console.trace` prints. |
| `crates/bunwasm-runtime/src/js/bootstrap.js`, `fallbackErrorText` | Host feature | Print the frames once under the fallback's label line. |
| `crates/bunwasm-runtime/src/modules.rs` and `natives.rs`, `sourceGeneration` | Host feature | Count changes to loaded sources and position maps, for the JSC frame cache. |
| `crates/bunwasm-runtime/src/source_column.rs` and `natives.rs`, `sourceColumn` | Host feature | Apply the inspector's callee and constructor column rules to the stored source line, returning only the column. |

## The header

The header follows `ErrorInstance::sanitizedToString` in Bun's WebKit fork at
`3d3257150c40a1aabdc5f8b48d5b33d0413674cb` (`Source/JavaScriptCore/runtime/ErrorInstance.cpp`),
which Bun uses for its own stacks. It reads data properties only, so no getter or Proxy
trap runs: a Proxy prototype is skipped, as JavaScriptCore's inquiry skips it.

- The name is the error's own `name` or its prototype's, looking no further. A missing,
  `undefined` or object name reads `Error`, so `class X extends TypeError {}` prints
  `Error`, as in Bun.
- The message is the error's own `message`. A missing or object message reads empty.
- `name: message` joins them, or either one alone when the other is empty.
- `Error.captureStackTrace` on anything but an error writes `Error`.

The browser reads the header when formatting a stack. The formatter in `bootstrap.js` preserves custom names and messages and skips accessor properties. [The stack adapter](structured-call-sites.md) handles captured call sites.

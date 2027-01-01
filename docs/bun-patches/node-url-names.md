## fileURLToPathBuffer

Upstream: Bun `src/js/node/url.ts`, which ports Node's `lib/internal/url.js`, revision `a7733435cf40429e3b35c36072769df2052b80f1`.

`url_path_buffer.ts` is `url.fileURLToPathBuffer`: the bytes of a path as the URL escapes them, so a file name in another
encoding than UTF-8 survives. `node:url` exports `URLPattern` too, which is the global.

## Classification

| Patch or source | Class | Change |
| --- | --- | --- |
| [`crates/bunwasm-runtime/src/js/url_path_buffer.ts`](#fileurltopathbuffer) | Port | Bun's function in TypeScript. |

[Ledger scope and pinned revisions](scope.md).

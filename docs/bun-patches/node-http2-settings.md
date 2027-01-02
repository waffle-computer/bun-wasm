## Settings and constants of node:http2

Upstream: Bun `src/js/node/http2.ts`, revision `a7733435cf40429e3b35c36072769df2052b80f1`.

`http2_constants.ts` has the constants, and `http2_settings.ts` has `getDefaultSettings`, `getPackedSettings`,
`getUnpackedSettings` with Bun's checks and messages. `node_http2.ts` adds the compatibility request and says for
`connect`, `createServer`, `createSecureServer` and `performServerHandshake` that there is no HTTP/2 connection:
Bun's sessions need its native `H2FrameParser`, which this build doesn't have. A program that reads the constants or
packs settings works, and one that connects gets an error that names the reason.

`tests/fixtures/http2-settings` and `tests/fixtures/node-constant-values` run the same on Linux.

## Classification

| Patch or source | Class | Change |
| --- | --- | --- |
| [`crates/bunwasm-runtime/src/js/http2_constants.ts`](#settings-and-constants-of-nodehttp2) | Port | Bun's table of constants. |
| [`crates/bunwasm-runtime/src/js/http2_settings.ts`](#settings-and-constants-of-nodehttp2) | Port | Bun's settings with its checks. |
| [`crates/bunwasm-runtime/src/js/node_http2.ts`](#settings-and-constants-of-nodehttp2) | Host feature | The module, and errors where a connection would begin. |

[Ledger scope and pinned revisions](scope.md).

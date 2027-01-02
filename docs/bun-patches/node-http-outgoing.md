## OutgoingMessage, interim responses and agent names

Upstream: Bun `src/js/node/_http_outgoing.ts`, `_http_server.ts`, `_http_agent.ts`, `http.ts` and `https.ts`, revision `a7733435cf40429e3b35c36072769df2052b80f1`.

`http_outgoing.ts` is `http.OutgoingMessage`: the headers, `validateHeaderName`, `appendHeader`, `flushHeaders`,
trailers and the writable surface. `ServerResponse` in `net.js` extends it, and `ClientRequest` counts as an instance.
`http_information.ts` has `writeInformation`, `writeEarlyHints`, `writeProcessing` and `setGlobalProxyFromEnv`.
`http_agent_name.ts` has `getName` of the two agents, and `http_agent.ts` checks the options that Bun checks.

Local changes: the transport is this runtime's own, so a message made without a connection fails at its first write as
Bun's does, and `setGlobalProxyFromEnv` with a proxy in the environment throws, because a page chooses no proxy. TLS
connections never enter the pool of raw sockets, whose key stays the plain name.

Bun 1.4.5's `_http_*` modules are not used: they need its native `HTTPParser`.

`tests/fixtures/http-agent-options` and the check of names compare with Linux.

A message has `closed`, `errored`, `socket`, `writableEnded`, `writableFinished` and `writableLength` from the start, with Bun's
values. `headers` and `chunkedEncoding` are missing; `tests/fixtures/builtin-names/exceptions.json` says so.

## Classification

| Patch or source | Class | Change |
| --- | --- | --- |
| [`crates/bunwasm-runtime/src/js/http_outgoing.ts`, `crates/bunwasm-runtime/src/js/http_information.ts`](#outgoingmessage-interim-responses-and-agent-names) | Port | Bun's message and interim responses over this runtime's connection. |
| [`crates/bunwasm-runtime/src/js/http_agent_name.ts`, `crates/bunwasm-runtime/src/js/http_agent.ts`](#outgoingmessage-interim-responses-and-agent-names) | Port | The names and the checks of Bun's agents. |
| [`crates/bunwasm-runtime/src/js/net_accepts.ts`](#outgoingmessage-interim-responses-and-agent-names) | Port | `net._setSimultaneousAccepts`, which warns and does nothing. |

[Ledger scope and pinned revisions](scope.md).

## Typed WebSocket byte-stream adapter

| Classification | Upstream | Local source | Reason |
| --- | --- | --- | --- |
| Host feature, original adapter | No copied implementation. RFC 6455 sections 4 through 7 and the existing Bun WebSocket API | `crates/bunwasm-runtime/src/js/websocket.ts` | Type the existing byte-stream adapter and its preview loader |

The original source is `websocket.js` at
`ac43127c85addabed7e0c2a4883247ae074e858c`. The separately generated
`ws_builtin.js` remains the unchanged websockets/ws v8.18.3 implementation.
No native, HTTP, TLS or transport implementation changes here.

Erased declarations describe frames, connection callbacks, peer state, Blob and
byte queues, handler arguments and the two-argument hostConnect native. The
preview bundler resolves a private factory import to the same TypeScript source.
Existing web tests load the canonical Node-stripped factory without checking in
compiled JavaScript.

Handler invocation now uses a discriminated tuple and exhaustive dispatch. The
compiler checks each handler's arguments without an assertion. The provider is
still called inside the same try block, its named property is read once and the
handler keeps that provider object as its receiver. The already Error-typed peer
error callback no longer asserts its message shape.

`scripts/runtime-websocket.test.ts` pins the complete original runtime syntax
after reversing the checked dispatcher and the exact state checks below. Pure synthetic controls compare
provider/getter reads, callback receivers, arguments, synchronous failures and
rejected promises. `scripts/runtime-types.test.ts` checks valid and invalid
native, connection, queue and correlated invocation types. Existing native
fixtures remain registered but require separate final-source qualification.

Nullable connection, handshake and peer reads, and queue extraction now use an
explicit null/undefined check at each original consumption point. The check
throws a TypeError for missing state instead of silently dropping work. It does
not prove the shape of values from untyped callers. Mutable fields are still read
inside deferred callbacks and after Blob conversion, not captured earlier. Queue
bookkeeping uses a synchronous helper without introducing another await. The
absent close timer is passed to clearTimeout as undefined rather than null.
Tests check the order of queued sends and the failures for missing state.

Three dynamic-boundary assertion exceptions remain intentionally visible. A caught
code keeps its raw value so each comparison and bitwise operation performs its
own JavaScript coercion, and the same value reaches the close callback. The
second optional error-handler lookup remains an ordinary member call. It can
throw or disappear after the first lookup, and its provider is the receiver.
Validating or caching either value would change these observable behaviors.
The caught message assertion permits property access with the original receiver,
including primitive getters and nullish access failures. Its value is `unknown`,
not an assumed string. None of these assertions proves an arbitrary caught value
has the declared shape. Their exact expressions are inventoried in the test.
Numeric public callback declarations are unchanged.

The owner selected real Bun behavior on 2026-10-26 and allowed these narrowly
tested exceptions. Native Bun 1.4.4, revision `38afee6c8`, is the message-constructor
oracle. Its executable SHA256 is
`10702245766b225e70bbf6235fd6b47214fd94b4760d00ffaed8ab0df57ac235`.
`ErrorEvent` converts a defined message to a string, defaults undefined to an
empty string, preserves the original error value, and throws on a Symbol.
The adapter now reads the message once after closing state and destroying the
connection. An init accessor defers conversion until the constructor reads the
message, after the global constructor lookup. Template interpolation preserves the
native string hint and Symbol failure; `String(message)` would accept Symbols.
This corrects the local web shim's raw-message forwarding without changing the
shared shim. A coercion failure prevents both error and close events.

CI-discovered pure controls compare against the installed native Bun
`ErrorEvent` constructor. They also run the canonical stripped adapter in Bun
with synthetic byte connections to pin both handler lookups, the second receiver,
getter failures, one code lookup, four independently varying coercions, BigInt
bitwise failures, raw close-code identity, and falsy getter/coercion throws.
The latter are adapter JavaScript controls, not claims that Bun's native socket
API exposes the same internal hooks. Dispatch is checked by its behavior: each
event reaches its own handler on the current handlers object, and a failure
reaches `error`.

Missing internal state fails at the explicit check, so invalid partial handshakes
can fail earlier and null-dereference error messages change. This is a deliberate
state validation change, not an annotation-only or whole-program parity claim.
No final guest/native-socket/browser acceptance is claimed. Historical guests are
not build evidence for this source. OS transport stays in Waffle; this change
only adapts the JavaScript WebSocket API to the existing byte connection.

## Close without a status code

`WebSocket.close()` with no code sends a close frame with an empty body, so the server reports 1005, as browsers and native Bun do; a reason without a code sends 1000. The peer's `close(null)` sends that empty frame, and server sockets keep their default of 1000. The `server.stop` check of `tests/fixtures/bun-probe-serve` compares the close codes with native Bun.

A handshake response whose header block is complete but holds a field name or value that `Headers` rejects fails with `Invalid WebSocket handshake` and close code 1006, the same as any other rejected response and as in Bun. Before, the `Headers.append` throw escaped the data callback and left the socket in `CONNECTING`.

`URL` is an old name of `url`, which Bun's class has (`src/jsc/bindings/webcore/JSWebSocket.cpp`). The hash includes it.

For the repository's lint rules, the server error handler's result is discarded with an explicit `void`; a rejection from an async handler stays unhandled, as a synchronous throw does. It does not change behavior.

## The events' classes

The events of a socket, and the `DOMException` that an early `send` or a wrong close code throws, are of the runtime's own classes (`internal.web`), whatever the program puts over the globals, as in native Bun. Before, the adapter looked the global up for each event.

## Closing behind a queued Blob

Reading a `Blob` is asynchronous here, so a `Blob` and everything sent after it wait in a queue. `close()` moves the socket to `CLOSING` at once and refuses later sends, but the close frame now waits until the queue is written. Before, the close frame went out first and the queued messages were dropped. Queued bytes are copied at `send()`, `ping()` and `pong()`, so the caller can reuse its buffer. If the other side closes first, or the connection ends, what is still queued is dropped. Messages, pings and pongs that arrive while the queue drains are not dispatched, as the socket is already closing. Once the close frame is out, neither side answers a ping any more, as in Bun. Bun writes an in-memory `Blob` synchronously in `WebSocket.cpp`, so it needs no such queue; the order that the server sees is the same.

The ten-second limit for the answer to a close frame starts when that frame is written, so a slow `Blob` gets the time it needs. The limit starts again as long as the queue in front of the host got shorter, so a slow peer gets everything that was sent. A peer that took nothing in one such period, or did not answer, ends with 1006, so at most twenty seconds after the last bytes left the queue. Bytes that the host has already taken are not visible here, so a peer that needs more than ten seconds for those alone is still cut off; Bun has no limit at all. A `Blob` that never finishes keeps the socket closing until the other side ends it or the program calls `terminate()`, which works in either wait and reports 1006. A read that fails while the socket is open reports one error and one close event with 1006, and one that finishes or fails after the end changes nothing. The end of the connection empties the queue and its part of `bufferedAmount`.

`ServerWebSocket.cork()` calls its callback with the socket as argument and receiver and returns the callback's result, like `cork` in Bun's `ServerWebSocket.rs`. The adapter still writes each frame at once.

`scripts/runtime-websocket.test.ts` holds a `Blob` back to check the order. `tests/fixtures/runtime-ts-websocket` compares both with native Bun.

// node:http2. Its settings and names are Bun's (http2_settings.ts, http2_constants.ts) and its compatibility
// classes too; a connection needs HTTP/2 framing, which is not in the guest.
(function (internal: BunWasm.Internal) {
  "use strict";
  const WHY = "HTTP/2 framing is not in this build; node:http and fetch() work";
  const { throwers } = internal.require("unsupported");
  const { createServer, createSecureServer, connect, performServerHandshake, ClientHttp2Session } = throwers("http2", WHY, [
    "createServer", "createSecureServer", "connect", "performServerHandshake", "ClientHttp2Session",
  ]);
  return {
    ...internal.require("http2_settings"),
    createServer,
    createSecureServer,
    performServerHandshake,
    Http2ServerRequest: internal.require("http2_request"),
    Http2ServerResponse: internal.require("http2_response"),
    connect,
    ClientHttp2Session,
  };
})

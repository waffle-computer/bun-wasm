// The underscored modules that Node keeps for old programs: views of the public ones
// (src/js/node/_http_*.ts, _stream_*.ts and _tls_*.ts in Bun).
(function (internal: BunWasm.Internal) {
  "use strict";
  type Names = Record<string, unknown>;
  type View = () => unknown;
  const http = () => internal.builtin("node:http") as Names;
  const stream = () => internal.builtin("node:stream") as unknown as Names;
  const tls = () => internal.builtin("node:tls") as Names;
  const pick = (from: Names, names: readonly string[]) => Object.fromEntries(names.map(name => [name, from[name]]));
  const deprecated = (message: string, code: string) => globalThis.process.emitWarning?.(message, "DeprecationWarning", code);

  // eslint-disable-next-line no-control-regex
  const notInHeader = /[^\t\x20-\x7e\x80-\xff]/;
  // eslint-disable-next-line no-control-regex
  const notInLenientHeader = /[\x00\x0a\x0d]|[^\x00-\xff]/;

  function httpCommon() {
    const { checkIsHttpToken } = internal.require("bun_builtins").require("internal:validators") as Names;
    return {
      ...pick(http(), ["validateHeaderName", "validateHeaderValue"]),
      _checkIsHttpToken: checkIsHttpToken,
      _checkInvalidHeaderChar: (text: string, lenient = false) => (lenient ? notInLenientHeader : notInHeader).test(text),
      chunkExpression: /(?:^|\W)chunked(?:$|\W)/i,
      continueExpression: /(?:^|\W)100-continue(?:$|\W)/i,
      CRLF: "\r\n",
      methods: http().METHODS,
    };
  }

  function streamWrap() {
    deprecated("The _stream_wrap module is deprecated.", "DEP0125");
    return stream();
  }

  function tlsView(module: string, names: readonly string[]) {
    const view = pick(tls(), names);
    deprecated(`The ${module} module is deprecated. Use \`node:tls\` instead.`, "DEP0192");
    return view;
  }

  const views: Record<string, View> = {
    _http_agent: () => pick(http(), ["Agent", "globalAgent"]),
    _http_client: () => pick(http(), ["ClientRequest"]),
    _http_common: httpCommon,
    _http_incoming: () => pick(http(), ["IncomingMessage"]),
    _http_outgoing: () => pick(http(), ["validateHeaderName", "validateHeaderValue", "OutgoingMessage"]),
    _http_server: () => pick(http(), ["Server", "ServerResponse"]),
    _stream_duplex: () => stream().Duplex,
    _stream_passthrough: () => stream().PassThrough,
    _stream_readable: () => stream().Readable,
    _stream_transform: () => stream().Transform,
    _stream_wrap: streamWrap,
    _stream_writable: () => stream().Writable,
    _tls_common: () => tlsView("_tls_common", ["SecureContext", "createSecureContext"]),
    _tls_wrap: () => tlsView("_tls_wrap", ["TLSSocket", "Server", "createServer", "connect"]),
  };
  return (name: string) => views[name]();
})

// The interim responses of http.ServerResponse and http.setGlobalProxyFromEnv(), from Bun's
// src/js/node/_http_server.ts and http.ts (docs/bun-patches/node-http-outgoing.md). Loaded on first use.
(function (internal: BunWasm.Internal) {
  "use strict";
  type Headers = Record<string, unknown> | readonly unknown[] | null | undefined;
  type Done = (error?: unknown) => void;
  type Response = { headersSent: boolean; _conn: { write(bytes: Uint8Array, done?: Done): void } };
  const Status = { SwitchingProtocols: 101, Processing: 102, EarlyHints: 103 } as const;
  const { validateHeaderName, validateHeaderValue } = internal.require("http_common");
  const checks = internal.require("node_checks");
  const { error } = checks;
  const PROXY_NAMES = ["http_proxy", "HTTP_PROXY", "https_proxy", "HTTPS_PROXY"] as const;

  function pairsOf(headers: Headers): (readonly [unknown, unknown])[] {
    if (headers === undefined || headers === null) return [];
    if (!Array.isArray(headers)) {
      checks.validateObject(headers, "headers");
      return Object.entries(headers);
    }
    if (Array.isArray(headers[0])) return headers as (readonly [unknown, unknown])[];
    if (headers.length % 2 !== 0) throw error("ERR_INVALID_ARG_VALUE", "TypeError", "headers", headers);
    return Array.from({ length: headers.length / 2 }, (_, index) => [headers[index * 2], headers[index * 2 + 1]] as const);
  }

  function writeInformation(response: Response, statusCode: number, headers: Headers, done?: Done) {
    if (response.headersSent) throw error("ERR_HTTP_HEADERS_SENT", "Error", "write");
    checks.validateInteger(statusCode, "statusCode", 100, 199);
    if (statusCode === Status.SwitchingProtocols) throw error("ERR_HTTP_INVALID_STATUS_CODE", "RangeError", statusCode);
    const reason = (internal.builtin("node:http") as { STATUS_CODES: Record<number, string> }).STATUS_CODES[statusCode] || "unknown";
    const lines = pairsOf(headers).map(([name, value]) => {
      validateHeaderName(name);
      validateHeaderValue(name, value);
      return `${name}: ${value}`;
    });
    const head = [`HTTP/1.1 ${statusCode} ${reason}`].concat(lines, "", "").join("\r\n");
    response._conn.write(internal.require("buffer").Buffer.from(head, "latin1"), done);
    return true;
  }

  function writeEarlyHints(response: Response, hints: Record<string, unknown>, done?: Done) {
    checks.validateObject(hints, "hints");
    if (hints.link === null || hints.link === undefined) return;
    const Link = checks.validateLinkHeaderValue(hints.link);
    if (Link.length === 0) return;
    const { link: _link, ...rest } = hints;
    writeInformation(response, Status.EarlyHints, { Link, ...rest }, done);
  }

  /** Without a proxy in the environment there is nothing to set, as in Bun. A proxy cannot be used: the browser decides how a request travels. */
  function setGlobalProxyFromEnv(env: unknown = globalThis.process.env) {
    checks.validateObject(env, "proxyEnv");
    const proxies = env as Record<string, string | undefined>;
    const proxy = PROXY_NAMES.find(name => proxies[name]);
    if (proxy) throw internal.require("unsupported").error(`http.setGlobalProxyFromEnv() with ${proxy}`, "the browser decides how a request travels");
    return function noopRestore() {};
  }

  return { writeInformation, writeEarlyHints, writeProcessing: (response: Response, done?: Done) => writeInformation(response, Status.Processing, null, done), setGlobalProxyFromEnv };
})

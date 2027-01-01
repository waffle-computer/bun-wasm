// http.Agent#getName and https.Agent#getName, after Bun's src/js/node/_http_agent.ts and https.ts. Requests
// share a connection only under one name, so each option that decides whom a connection trusts is a part of it.
(function (internal: BunWasm.Internal) {
  "use strict";
  type Options = Record<string, unknown>;
  type Part = (options: Options) => unknown;
  const { isAnyArrayBuffer } = (internal.builtin("node:util") as { types: { isAnyArrayBuffer(value: unknown): value is ArrayBufferLike } }).types;
  const bytes = (memory: ArrayBufferLike, start?: number, length?: number) => internal.require("buffer").Buffer.from(memory, start, length);
  const isObject = (value: unknown): value is object => (typeof value === "object" && value !== null) || typeof value === "function";

  const numbers = new WeakMap<object, number>();
  let lastNumber = 0;
  function numberOf(value: object): number {
    const known = numbers.get(value);
    if (known !== undefined) return known;
    lastNumber += 1;
    numbers.set(value, lastNumber);
    return lastNumber;
  }

  function contents(value: unknown): unknown {
    if (!isObject(value)) return value;
    if (Array.isArray(value)) return value.map(contents).join(",");
    if (isAnyArrayBuffer(value)) return bytes(value);
    if (value instanceof DataView) return bytes(value.buffer, value.byteOffset, value.byteLength);
    if (ArrayBuffer.isView(value)) return value;
    // A key with its passphrase, which only decrypts it.
    const { pem } = value as { pem?: unknown };
    if (pem !== undefined && pem !== null) return contents(pem);
    // What an object without contents holds is not to be read here, so it is named by itself.
    return `[object #${numberOf(value)}]`;
  }

  function pfxContents({ pfx, passphrase }: Options): unknown {
    const isEntry = isObject(pfx) && !ArrayBuffer.isView(pfx) && (pfx as { buf?: unknown }).buf !== undefined;
    if (!Array.isArray(pfx) && !isEntry) return contents(pfx);
    const entries = (Array.isArray(pfx) ? pfx : [pfx]) as ({ buf?: unknown; passphrase?: unknown } | null)[];
    return entries.map(entry => `:${contents(entry?.buf || entry)}:${entry?.passphrase || passphrase}`).join("");
  }

  const given = (name: string): Part => options => options[name] || "";
  const defined = (name: string): Part => options => options[name] ?? "";
  const content = (name: string): Part => options => (options[name] ? contents(options[name]) : "");
  /** In the order of Node, which joins them with colons. */
  const PARTS: readonly Part[] = [
    content("ca"), content("cert"), given("clientCertEngine"), given("ciphers"), content("key"),
    options => (options.pfx ? pfxContents(options) : ""), defined("rejectUnauthorized"),
    ({ servername, host }) => (servername && servername !== host ? servername : ""),
    given("minVersion"), given("maxVersion"), given("secureProtocol"), content("crl"), defined("honorCipherOrder"), given("ecdhCurve"),
    content("dhparam"), defined("secureOptions"), given("sessionIdContext"),
    ({ sigalgs }) => (sigalgs ? JSON.stringify(sigalgs) : ""), given("privateKeyIdentifier"), given("privateKeyEngine"),
  ];
  const FILES = ["certFile", "keyFile", "caFile"];

  function plainName({ host, port, localAddress, family, socketPath }: Options): string {
    const name = `${host || "localhost"}:${port || ""}:${localAddress || ""}`;
    const version = family === 4 || family === 6 ? `:${family}` : "";
    return `${name}${version}${socketPath ? `:${socketPath}` : ""}`;
  }

  function secureName(options: Options): string {
    const named = [plainName(options)].concat(PARTS.map(part => String(part(options)))).join(":");
    // Node's name has no place for these, so a name without them stays Node's.
    const files = FILES.filter(name => options[name]).map(name => `:${name}=${JSON.stringify(options[name])}`);
    const chain = options.allowPartialTrustChain ? ":allowPartialTrustChain" : "";
    const context = options.secureContext ? `:secureContext=${contents(options.secureContext)}` : "";
    return `${named}${files.join("")}${chain}${context}`;
  }

  return { plainName, secureName };
})

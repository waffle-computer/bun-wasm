// The smaller members of `Bun` that few programs use, after Bun's src/runtime/api/BunObject.rs.
// `bun.js` loads them on first use.
(function (internal: BunWasm.Internal) {
  "use strict";
  const { native } = internal;
  const INVALID_ARG_TYPE = "ERR_INVALID_ARG_TYPE";
  const INVALID_ARG_VALUE = "ERR_INVALID_ARG_VALUE";
  const UNKNOWN_ENCODING = "ERR_UNKNOWN_ENCODING";
  const LARGEST_BUFFER = 0xffff_ffff;
  const LINE_FEED = 0x0a;
  const LOWEST_AGGRESSION = 0;
  const UUID_BYTES = 16;
  const HEX = "hex";
  const UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
  // The well-known namespaces of RFC 9562, which differ in one byte.
  const NAMESPACES: Readonly<Record<string, string>> = {
    dns: "6ba7b810-9dad-11d1-80b4-00c04fd430c8",
    url: "6ba7b811-9dad-11d1-80b4-00c04fd430c8",
    oid: "6ba7b812-9dad-11d1-80b4-00c04fd430c8",
    x500: "6ba7b814-9dad-11d1-80b4-00c04fd430c8",
  };
  const ENCODINGS: ReadonlySet<string> = new Set([HEX, "utf8", "utf-8", "ucs2", "ucs-2", "utf16le", "utf-16le", "latin1", "binary", "ascii", "base64", "base64url", "buffer"]);

  const withCode = <Kind extends Error>(error: Kind, code: string) => Object.assign(error, { code });
  const invalidArgument = (message: string) => withCode(new TypeError(message), INVALID_ARG_TYPE);
  const isBytes = (value: unknown): value is Uint8Array => ArrayBuffer.isView(value) || value instanceof ArrayBuffer || value instanceof SharedArrayBuffer;

  function allocUnsafe(size: unknown): Uint8Array {
    internal.require("node_checks").validateInteger(size, "size", 0, LARGEST_BUFFER);
    return new Uint8Array(size as number);
  }

  /** The bytes as Latin-1, or the units of a Uint16Array as UTF-16. */
  function arrayBufferToString(buffer: unknown): string {
    if (!isBytes(buffer) || buffer instanceof DataView) throw invalidArgument("Expected an ArrayBuffer");
    const { buffer: memory, byteOffset, byteLength } = internal.toUint8(buffer);
    return internal.require("buffer").Buffer.from(memory, byteOffset, byteLength).toString(buffer instanceof Uint16Array ? "utf16le" : "latin1");
  }

  /** Bun answers the level before. The browser alone decides when to collect, so there is no other than the lowest. */
  function gcAggressionLevel(...given: unknown[]): number {
    if (given.length === 0) return LOWEST_AGGRESSION;
    if (typeof given[0] !== "number") throw invalidArgument("scale must be a number");
    if (Math.trunc(given[0]) > LOWEST_AGGRESSION) throw internal.require("unsupported").error("Bun.unsafe.gcAggressionLevel", "the browser decides when to collect");
    return LOWEST_AGGRESSION;
  }

  function preconnect(...given: unknown[]): void {
    if (given.length === 0) throw withCode(new TypeError("Not enough arguments to 'fetch.preconnect'. Expected 1, got 0."), "ERR_MISSING_ARGS");
    const url = typeof given[0] === "object" ? String((given[0] as { href?: unknown } | null)?.href) : String(given[0]);
    if (!internal.web.URL.canParse(url)) throw invalidArgument("Invalid URL");
    if (!/^https?:/i.test(url)) throw invalidArgument("URL must be HTTP or HTTPS");
    // A hint: the browser keeps the connections of a page, and opens this one with the first request.
  }

  function indexOfLine(buffer: unknown, offset: unknown): number {
    if (!isBytes(buffer)) throw invalidArgument("buffer must be an ArrayBuffer or ArrayBufferView");
    const start = typeof offset === "number" && offset > 0 ? Math.trunc(offset) : 0;
    return internal.toUint8(buffer).indexOf(LINE_FEED, start);
  }

  function bytesOf(value: unknown, what: string): Uint8Array {
    if (typeof value === "string") return native.utf8Encode(value);
    if (isBytes(value)) return internal.toUint8(value);
    throw invalidArgument(`${what} must be a string, ArrayBuffer or ArrayBufferView`);
  }

  function namespaceBytes(namespace: unknown): Uint8Array {
    if (typeof namespace !== "string") {
      const bytes = bytesOf(namespace, "namespace");
      if (bytes.length === UUID_BYTES) return bytes;
      throw withCode(new TypeError("Namespace must be exactly 16 bytes"), INVALID_ARG_VALUE);
    }
    const uuid = NAMESPACES[namespace.toLowerCase()] ?? namespace;
    if (!UUID.test(uuid)) throw withCode(new TypeError("Invalid UUID format for namespace"), INVALID_ARG_VALUE);
    return internal.require("buffer").Buffer.from(uuid.replaceAll("-", ""), HEX);
  }

  function uuidEncoding(encoding: unknown): string {
    if (typeof encoding !== "string") return HEX;
    if (ENCODINGS.has(encoding.toLowerCase())) return encoding.toLowerCase();
    throw withCode(new TypeError("Encoding must be one of base64, base64url, hex, or buffer"), UNKNOWN_ENCODING);
  }

  /** The first 16 bytes of the SHA-1 of the namespace and the name, marked as version 5. */
  function randomUUIDv5(name: unknown, namespace: unknown, encoding: unknown): string | Uint8Array {
    const { Buffer } = internal.require("buffer");
    const nameBytes = bytesOf(name, "name");
    const space = namespaceBytes(namespace);
    const format = uuidEncoding(encoding);
    const hash = internal.require("bun_hash_classes").SHA1.hash(internal.concatBytes([space, nameBytes]));
    const uuid = Buffer.from(hash.subarray(0, UUID_BYTES));
    uuid[6] = (uuid[6] & 0x0f) | 0x50;
    uuid[8] = (uuid[8] & 0x3f) | 0x80;
    if (format === "buffer") return uuid;
    const text = uuid.toString(format);
    return format === HEX ? text.replace(/^(.{8})(.{4})(.{4})(.{4})/, "$1-$2-$3-$4-") : text;
  }

  async function streamForm(stream: ReadableStream<unknown>, type: string): Promise<FormData> {
    const bytes = await (globalThis.Bun as unknown as BunWasm.BunNames).readableStreamToBytes(stream);
    return internal.web.parseForm(bytes, type, reason => new Error(`${reason} while parsing FormData`));
  }

  /** The boundary as text or bytes makes the body multipart; without one it is a query string. */
  function readableStreamToFormData(stream: unknown, boundary: unknown): Promise<FormData> {
    if (!(stream instanceof internal.web.ReadableStream)) {
      throw internal.require("node_checks").error(INVALID_ARG_TYPE, "TypeError", "stream", "ReadableStream", stream);
    }
    if (boundary === undefined || boundary === null) return streamForm(stream, "application/x-www-form-urlencoded");
    const text = isBytes(boundary) ? new internal.web.TextDecoder().decode(internal.toUint8(boundary)) : String(boundary);
    return streamForm(stream, `multipart/form-data; boundary=${text}`);
  }

  return { allocUnsafe, arrayBufferToString, gcAggressionLevel, indexOfLine, invalidArgument, preconnect, randomUUIDv5, readableStreamToFormData };
})

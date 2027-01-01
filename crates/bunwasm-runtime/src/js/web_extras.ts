// The members of the web classes that few programs use, loaded with their first call.
(function (internal: BunWasm.Internal) {
  "use strict";
  const { invalidArgument } = internal.require("bun_extras");
  const isBytes = (value: unknown): value is Uint8Array => ArrayBuffer.isView(value) || value instanceof ArrayBuffer || value instanceof SharedArrayBuffer;

  const readOnlyBlob = () => invalidArgument("Cannot write to a Blob backed by bytes, which are always read-only");

  function inputBytes(input: unknown): Uint8Array {
    if (input === undefined || input === null) throw invalidArgument("input must not be empty");
    if (typeof input === "string") return internal.native.utf8Encode(input);
    if (isBytes(input)) return internal.toUint8(input);
    if (input instanceof internal.web.Blob) return input._bytes();
    throw invalidArgument("input must be a string or ArrayBufferView");
  }

  function boundaryText(boundary: unknown): string {
    if (boundary === undefined || boundary === null) return "";
    if (typeof boundary === "string") return boundary;
    if (isBytes(boundary)) return new internal.web.TextDecoder().decode(internal.toUint8(boundary));
    throw invalidArgument("boundary must be a string or ArrayBufferView");
  }

  /** Bun's FormData.from: a query string, or with a boundary a multipart body. */
  function formDataFrom(input: unknown, boundary: unknown): FormData {
    const bytes = inputBytes(input);
    const text = boundaryText(boundary);
    const type = text === "" ? "application/x-www-form-urlencoded" : `multipart/form-data; boundary=${text}`;
    return internal.web.parseForm(bytes, type, reason => new Error(`${reason} while parsing FormData`));
  }

  return { formDataFrom, readOnlyBlob };
})

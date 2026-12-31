// Bun internal modules that generated builtins (node-fetch, undici,
// fast-utf8-stream) require, implemented over bun-wasm's own node:stream and
// error helpers so their classes match what user code sees. Adapted from Bun's
// src/js/internal/webstreams_adapters.ts (ReadableFromWeb),
// src/js/internal/tls.ts (nodeClientTlsToNative), and
// src/js/internal/validators.ts; see
// docs/bun-patches/bun-thirdparty-fetch-builtins.md,
// docs/bun-patches/bun-fast-utf8-stream.md and docs/bun-patches/readline-input.md.
(function (internal: BunWasm.Internal) {
  "use strict";
  type ReadableOptions = { objectMode?: boolean; highWaterMark?: number; encoding?: string; signal?: AbortSignal; responseBody?: boolean };
  type NodeReadable = {
    push(chunk: unknown): boolean;
    destroy(error?: unknown): unknown;
  };
  type ReadableClass = new (options: object) => NodeReadable;
  type WebReader = ReadableStreamDefaultReader<unknown>;
  const { Readable } = internal.builtin("node:stream") as { Readable: ReadableClass };
  const then = Promise.prototype.then;

  function settle(promise: Promise<unknown>, callback: (error?: unknown) => void, error: unknown) {
    // Both reactions are attached here; the derived promise is unused.
    void then.call(promise, () => callback(error), (cancelError: unknown) => callback(error ?? cancelError));
  }

  class ReadableFromWeb extends Readable {
    #reader: WebReader | undefined;
    #closed: boolean;
    #stream: ReadableStream | undefined;
    // node-fetch, undici: `stream` is a Response body, which text(), json(), ... lock for good.
    #responseBody: boolean;

    constructor(options: ReadableOptions, stream: ReadableStream) {
      const { objectMode, highWaterMark, encoding, signal, responseBody = false } = options;
      super({ objectMode, highWaterMark, encoding, signal });
      this.#reader = undefined;
      this.#stream = stream;
      this.#closed = false;
      this.#responseBody = responseBody;
    }

    // Locked before this wrapper opened it: a body method has the contents, nothing to read or cancel.
    #takenByResponse(stream: ReadableStream) {
      return this.#responseBody && stream.locked;
    }

    #handleDone(reader: WebReader) {
      reader.releaseLock();
      this.#reader = undefined;
      this.#closed = true;
      this.push(null);
    }

    #handleError(reader: WebReader | undefined, error: unknown) {
      if (reader) {
        this.#reader = undefined;
        try {
          reader.releaseLock();
        } catch {}
      }
      this.#closed = true;
      this.destroy(error);
    }

    #open(): WebReader | undefined {
      const stream = this.#stream;
      if (!stream) return this.#reader;
      this.#stream = undefined;
      if (this.#takenByResponse(stream)) {
        this.#closed = true;
        this.push(null);
        return undefined;
      }
      return (this.#reader = stream.getReader());
    }

    // One reader.read() per _read(), as in Bun: readMany() would drain a
    // start()-enqueued source before the consumer can abort.
    _read() {
      if (this.#closed) return;
      const reader = this.#open();
      if (!reader) return;
      // Both reactions are attached here; the derived promise is unused.
      void then.call(
        reader.read(),
        (chunk: ReadableStreamReadResult<unknown>) => {
          if (this.#closed) return;
          if (chunk.done) this.#handleDone(reader);
          else this.push(chunk.value);
        },
        (error: unknown) => this.#handleError(reader, error),
      );
    }

    _destroy(error: unknown, callback: (error?: unknown) => void) {
      if (this.#closed) return callback(error);
      this.#closed = true;
      const reader = this.#reader;
      if (reader) {
        this.#reader = undefined;
        return settle(reader.cancel(error), callback, error);
      }
      const stream = this.#stream;
      this.#stream = undefined;
      if (stream && !this.#takenByResponse(stream)) return settle(stream.cancel(error), callback, error);
      callback(error);
    }
  }

  const nodeClientTlsKeys = [
    "rejectUnauthorized", "ca", "cert", "key", "pfx", "passphrase", "servername", "checkServerIdentity",
    "ciphers", "secureOptions", "minVersion", "maxVersion", "crl", "sigalgs", "ecdhCurve", "allowPartialTrustChain",
  ];

  // `options` of tls.connect() (an https.Agent's options) to the `tls` option of fetch().
  function nodeClientTlsToNative(options: Record<string, unknown>) {
    let tls: Record<string, unknown> | undefined;
    for (const name of nodeClientTlsKeys) {
      let value = options[name];
      if (value == null || value === "") continue;
      if (name === "rejectUnauthorized") value = value !== false;
      else if (name === "allowPartialTrustChain" && value !== true) continue;
      (tls ??= { __proto__: null })[name] = value;
    }
    return tls;
  }

  function aggregateTwoErrors(innerError: Error | undefined, outerError: (Error & { errors?: Error[]; code?: string }) | undefined) {
    if (innerError && outerError && innerError !== outerError) {
      if (Array.isArray(outerError.errors)) {
        outerError.errors.push(innerError);
        return outerError;
      }
      const err: AggregateError & { code?: string } = new AggregateError([outerError, innerError], outerError.message);
      err.code = outerError.code;
      return err;
    }
    return innerError || outerError;
  }

  const errors = internal.require("bun_builtin_errors");

  type StreamCore = {
    validators: Record<string, unknown>;
    eos: unknown;
    Stream: { destroy?: (stream: unknown, err?: unknown) => void };
  };
  const streamCore = () => internal.require("node_stream_core") as StreamCore;
  const nodeStream = () => internal.builtin("node:stream") as {
    Readable: unknown;
    Writable: unknown;
    addAbortSignal: unknown;
  };
  let cachedValidators: Record<string, unknown> | undefined;
  function streamValidators() {
    return (cachedValidators ??= {
      kValidateObjectNone: 0,
      kValidateObjectAllowNullable: 1,
      kValidateObjectAllowArray: 2,
      kValidateObjectAllowFunction: 4,
      ...streamCore().validators,
      ...errors.validators,
    });
  }

  const Shown = { Wide: /^\p{Emoji_Presentation}$/u, Nothing: /^[\p{Cc}\p{Cf}\p{Me}\p{Mn}\p{Emoji_Modifier}]$/u } as const;
  const SOFT_HYPHEN = "\u00ad";
  function columnsOf(character: string): number {
    if (Shown.Wide.test(character) || Bun.stringWidth(character) === 2) return 2;
    return character !== SOFT_HYPHEN && Shown.Nothing.test(character) ? 0 : 1;
  }
  /** `getStringWidth` in Bun's src/js/internal/util/inspect.js. As in Node, each code point counts, also in an emoji of several. */
  function getStringWidth(text: string, removeControlChars = true): number {
    const { stripVTControlCharacters } = internal.builtin("node:util") as { stripVTControlCharacters(text: string): string };
    const shown = removeControlChars ? stripVTControlCharacters(text) : text;
    return Array.from(shown.normalize("NFC"), columnsOf).reduce((width, columns) => width + columns, 0);
  }

  // What readline takes from Bun's shims for node:repl. A guest has no permission model.
  const nodeShims = {
    debuglog: (section: string) => (internal.builtin("node:util") as { debuglog(section: string): unknown }).debuglog(section),
    isEnabled: () => false,
    has: () => true,
  };

  return {
    "internal:abort_listener": { get addAbortListener() { return internal.require("events").addAbortListener; } },
    "internal:repl/node-shims": nodeShims,
    get "internal:util/inspect"() {
      const { inspect } = internal.builtin("node:util") as { inspect: unknown };
      return { inspect, getStringWidth };
    },
    "internal:webstreams_adapters": { _ReadableFromWeb: ReadableFromWeb },
    "internal:tls": { nodeClientTlsToNative },
    "internal:errors": { aggregateTwoErrors },
    get "internal:validators"() { return streamValidators(); },
    get "internal:streams/readable"() { return nodeStream().Readable; },
    get "internal:streams/writable"() { return nodeStream().Writable; },
    get "internal:streams/end-of-stream"() { return streamCore().eos; },
    get "internal:streams/add-abort-signal"() { return { addAbortSignal: nodeStream().addAbortSignal }; },
    get "internal:streams/destroy"() { return { destroyer: streamCore().Stream.destroy }; },
    makeAbortError: errors.makeAbortError,
    makeBuiltinError: errors.makeBuiltinError,
  } as Record<string, unknown>;
})

// http.OutgoingMessage: the headers and the writable surface that ServerResponse (net.js) builds on. The
// contract is Bun's src/js/node/_http_outgoing.ts (docs/bun-patches/node-http-outgoing.md). A message made
// directly has no connection: its first write fails in _implicitHeader(), as in Bun.
(function (internal: BunWasm.Internal) {
  "use strict";
  type Value = string | number | readonly string[];
  type Callback = (error?: Error) => void;
  type Destroyable = { destroy(error?: unknown): unknown; setTimeout(ms: number): unknown; cork?(): void; uncork?(): void };
  const Stream = internal.builtin("node:stream") as unknown as new () => BunWasm.NodeEmitter;
  const { validateHeaderName, validateHeaderValue } = internal.require("http_common");
  const { error } = internal.require("node_checks");
  const DEFAULT_HIGH_WATER_MARK = 65536;

  const sent = (action: string) => error("ERR_HTTP_HEADERS_SENT", "Error", action);

  class OutgoingMessage extends Stream {
    _headers = new Map<string, [name: string, value: Value]>();
    _header: string | null = null;
    _trailers: [name: string, value: string][] = [];
    headersSent = false;
    destroyed = false;
    finished = false;
    sendDate = false;
    shouldKeepAlive = true;
    writableHighWaterMark = DEFAULT_HIGH_WATER_MARK;
    writableEnded = false;
    writableFinished = false;
    closed = false;
    errored: unknown = null;
    socket: Destroyable | null | undefined = null;
    declare req: unknown;

    get connection() { return this.socket; }
    set connection(socket) { this.socket = socket; }
    get writableObjectMode() { return false; }
    get writableNeedDrain() { return false; }
    get writableCorked() { return 0; }
    get writableLength() { return 0; }

    setHeader(name: string, value: Value) {
      if (this.headersSent) throw sent("set");
      const key = validateHeaderName(name).toLowerCase();
      validateHeaderValue(name, value);
      this._headers.set(key, [String(name), value]);
      return this;
    }

    setHeaders(headers: Iterable<readonly [string, Value]> & { keys?: unknown; get?: unknown }) {
      if (this.headersSent) throw sent("set");
      if (!headers || Array.isArray(headers) || typeof headers.keys !== "function" || typeof headers.get !== "function") {
        throw error("ERR_INVALID_ARG_TYPE", "TypeError", "headers", ["Headers", "Map"], headers);
      }
      // Each cookie comes on its own, and a later one must not replace an earlier one.
      let cookies: string[] = [];
      for (const [name, value] of headers) {
        if (name === "set-cookie") cookies = cookies.concat(value as string | string[]);
        else this.setHeader(name, value);
      }
      if (cookies.length) this.setHeader("set-cookie", cookies);
      return this;
    }

    appendHeader(name: string, value: Value) {
      if (this.headersSent) throw sent("append");
      const key = validateHeaderName(name).toLowerCase();
      validateHeaderValue(name, value);
      const entry = this._headers.get(key);
      if (!entry) return this.setHeader(name, value);
      entry[1] = ([] as string[]).concat(entry[1] as string, value as string);
      return this;
    }

    getHeader(name: string) { return this._headers.get(String(name).toLowerCase())?.[1]; }
    hasHeader(name: string) { return this._headers.has(String(name).toLowerCase()); }
    getHeaderNames() { return Object.keys(Object.fromEntries(this._headers)); }
    getRawHeaderNames() { return this.getHeaderNames().map(key => this._headers.get(key)![0]); }

    getHeaders(): Record<string, Value> {
      const headers = Object.create(null) as Record<string, Value>;
      for (const [key, [, value]] of this._headers) headers[key] = value;
      return headers;
    }

    removeHeader(name: string) {
      if (this.headersSent) throw sent("remove");
      const key = String(name).toLowerCase();
      this._headers.delete(key);
      if (key === "date") this.sendDate = false;
    }

    addTrailers(headers: Record<string, Value> | readonly (readonly [string, Value])[]) {
      this._trailers = [];
      const pairs = Array.isArray(headers) ? headers as readonly (readonly [string, Value])[] : Object.entries(headers as Record<string, Value>);
      for (const [name, value] of pairs) {
        validateHeaderName(name);
        validateHeaderValue(name, value);
        for (const item of ([] as unknown[]).concat(value)) this._trailers.push([name, String(item)]);
      }
      return this;
    }

    _implicitHeader(): void {
      throw error("ERR_METHOD_NOT_IMPLEMENTED", "Error", "_implicitHeader()");
    }

    flushHeaders() {
      if (!this._header) this._implicitHeader();
    }

    write(chunk: unknown, _encoding?: unknown, _callback?: Callback): boolean {
      if (chunk === null) throw error("ERR_STREAM_NULL_VALUES", "TypeError");
      if (typeof chunk !== "string" && !(chunk instanceof Uint8Array)) {
        throw error("ERR_INVALID_ARG_TYPE", "TypeError", "chunk", ["string", "Buffer", "Uint8Array"], chunk);
      }
      this._implicitHeader();
      return false;
    }

    end(chunk?: unknown, encoding?: unknown, callback?: Callback) {
      if (chunk && typeof chunk !== "function") this.write(chunk, encoding, callback);
      else this._implicitHeader();
      return this;
    }

    /** Writes are already joined by the kernel's socket, so holding them back only keeps the calls valid. */
    cork() { this.socket?.cork?.(); }
    uncork() { this.socket?.uncork?.(); }

    setTimeout(ms: number, callback?: () => void) {
      if (callback) this.on("timeout", callback);
      if (this.socket) this.socket.setTimeout(ms);
      else this.once("socket", socket => { (socket as Destroyable).setTimeout(ms); });
      return this;
    }

    destroy(reason?: unknown) {
      if (this.destroyed) return this;
      this.destroyed = true;
      this.errored = reason;
      if (this.socket) this.socket.destroy(reason);
      else internal.nextTick(() => { this.closed = true; this.emit("close"); });
      return this;
    }

    pipe() {
      this.emit("error", error("ERR_STREAM_CANNOT_PIPE", "Error"));
    }
  }

  // Node's ClientRequest is an OutgoingMessage. Ours is a Writable with the same members, one class for
  // http and one for https, and counts as an instance too.
  const requests: (abstract new (...args: never[]) => object)[] = [];
  const isInstance = Function.prototype[Symbol.hasInstance];
  Object.defineProperty(OutgoingMessage, Symbol.hasInstance, {
    value(this: Function, object: unknown): boolean {
      if (isInstance.call(this, object)) return true;
      return this === OutgoingMessage && requests.some(Request => object instanceof Request);
    },
  });
  const asOutgoingMessage = (Request: typeof requests[number]) => void requests.push(Request);

  return { OutgoingMessage, asOutgoingMessage };
})

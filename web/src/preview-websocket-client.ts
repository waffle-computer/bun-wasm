// A page on a preview origin runs the runtime's own WebSocket over a MessagePort. The page that shows the preview opens
// the socket from structured fields (preview-origin/port-session.ts), so this side sends them and no raw upgrade.
import websocketFactory from "bun-wasm:websocket";
import { latin1 } from "./net/http-exchange";
import { SOCKET_MISSED_PINGS, SOCKET_PING_MS, SW_SOCKET } from "./preview-origin/protocol";

const nativeWebSocket = globalThis.WebSocket;
// Captured before the previewed app can replace the global.
const { Boolean } = globalThis;
const encoder = new TextEncoder();
const accepts = new Map<string, string>();
const connections = new Set<Connection>();
const streams = new Map<number, MessagePort>();
let nextStream = 1;
/**
 * How long an upgrade may wait for the server's complete response header. A tab can take a tunnel and
 * then drop it without a word (its dev server stopped while ownership moved, or the tab went away), and
 * only Chromium reports that port as closed. Vite never retries an attempt that does not settle, so it
 * fails here and Vite opens its fallback socket, which reaches whichever tab serves the port now.
 */
const HANDSHAKE_MS = 10_000;
/** The runtime rejects a longer response header (crates/bunwasm-runtime/src/js/websocket.ts). */
const MAX_RESPONSE_HEAD = 16_384;
/**
 * So much may be on its way to the server that it hasn't taken yet. The runtime ends a connection at 1 MiB, and counts
 * a little more for each message than it has.
 */
const UNREAD_BYTES = 256 * 1024;

function concatBytes(chunks: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(chunks.reduce((size, bytes) => size + bytes.length, 0));
  let at = 0;
  for (const bytes of chunks) { out.set(bytes, at); at += bytes.length; }
  return out;
}

function bufferFrom(input: string | ArrayBuffer | ArrayLike<number>) {
  const bytes = typeof input === "string" ? encoder.encode(input) : new Uint8Array(input);
  return Object.assign(bytes, {
    toString(encoding: string) {
      if (encoding === "base64") return btoa(String.fromCharCode(...bytes));
      if (encoding === "latin1") return latin1(bytes);
      return new TextDecoder().decode(bytes);
    },
  });
}

class Connection {
  closed = false;
  queue: Uint8Array[] = [];
  get bufferedAmount(): number { return this.queue.reduce((size, bytes) => size + bytes.length, 0) + this.unreadBytes; }
  /** The sizes of the messages that the server hasn't taken yet, the oldest first. */
  private readonly unread: number[] = [];
  private unreadBytes = 0;
  private taken = Promise.withResolvers<void>();
  onData: ((bytes: Uint8Array) => void) | null = null;
  onEnd: (() => void) | null = null;
  onClose: (() => void) | null = null;
  onError: ((error: Error) => void) | null = null;
  private port: MessagePort;
  private sending = Promise.resolve();
  private timer: ReturnType<typeof setTimeout>;
  private acceptInput: string | null = null;
  private upgrading = true;
  private answered = false;
  /** The response so far, until its header ends and the runtime accepts or rejects the handshake. */
  private responseHead: string | null = "";
  private missedPings = 0;
  private pinger: ReturnType<typeof setInterval> | undefined;
  private readonly peerGone = () => this.fail("The IDE tab serving this preview went away");

  constructor(handle: number) {
    const port = streams.get(handle);
    if (!port) throw new Error("Missing preview stream");
    streams.delete(handle);
    this.port = port;
    connections.add(this);
    this.timer = setTimeout(() => this.fail("Preview WebSocket handshake timed out"), HANDSHAKE_MS);
    port.onmessage = (event: MessageEvent<unknown>) => this.receive(event.data);
    // Chromium reports a port whose other end's tab is gone. watchPeer() covers the other browsers.
    port.addEventListener("close", this.peerGone);
  }

  private receive(message: unknown): void {
    if (!message || typeof message !== "object" || !("type" in message)) return;
    this.answered = true;
    this.missedPings = 0;
    if (this.closed) { this.port.close(); return; }
    // "accepted" only says a tab took the tunnel. The server's complete response header settles the handshake.
    if (message.type === "accepted") return;
    if (message.type === "pull") { this.took(); return; }
    if (message.type === "ping") { this.port.postMessage({ type: "pong" }); return; }
    if (message.type === "data" && "chunk" in message && message.chunk instanceof Uint8Array) { this.readHead(message.chunk); this.onData?.(message.chunk); return; }
    if (message.type === "end") { this.onEnd?.(); this.destroy(); return; }
    if (message.type === "error") this.fail("Preview server stopped or refused the connection");
  }

  private fail(message: string): void {
    this.onError?.(new Error(message));
    this.destroy();
  }

  private readHead(chunk: Uint8Array): void {
    if (this.responseHead === null) return;
    this.responseHead += latin1(chunk);
    if (!this.responseHead.includes("\r\n\r\n") && this.responseHead.length <= MAX_RESPONSE_HEAD) return;
    this.responseHead = null;
    clearTimeout(this.timer);
    this.watchPeer();
  }

  /**
   * The other end is the IDE tab serving this preview, and only Chromium reports when that tab
   * crashed, closed or dropped the tunnel. An open socket asks it now and then, and fails once it
   * stops answering.
   */
  private watchPeer(): void {
    this.pinger = setInterval(() => {
      if (this.missedPings >= SOCKET_MISSED_PINGS) { this.fail("The IDE tab serving this preview stopped answering"); return; }
      this.missedPings++;
      this.port.postMessage({ type: "ping" });
    }, SOCKET_PING_MS);
  }

  write(bytes: Uint8Array): void {
    if (this.closed) return;
    const owned = bytes.slice();
    this.queue.push(owned);
    this.sending = this.sending.then(() => this.writeReady(owned)).catch((error) => this.fail(String(error)));
  }

  private async writeReady(bytes: Uint8Array): Promise<void> {
    const upgrade = this.upgrading ? await this.upgradeRequest(bytes) : null;
    await this.room(bytes.length);
    this.queue.shift();
    if (this.closed) return;
    if (upgrade) { this.port.postMessage(upgrade); return; }
    this.unread.push(bytes.length);
    this.unreadBytes += bytes.length;
    this.port.postMessage({ type: "data", chunk: bytes }, [bytes.buffer]);
  }

  /** Resolves when the server can be sent so much more. A message that is larger than the limit goes alone. */
  private async room(bytes: number): Promise<void> {
    while (!this.closed && this.unread.length > 0 && this.unreadBytes + bytes > UNREAD_BYTES) await this.taken.promise;
  }

  /** The server has taken the oldest message. */
  private took(): void {
    this.unreadBytes -= this.unread.shift() ?? 0;
    const { taken } = this;
    this.taken = Promise.withResolvers();
    taken.resolve();
  }

  private async upgradeRequest(bytes: Uint8Array): Promise<OpenFields> {
    this.upgrading = false;
    const request = new TextDecoder().decode(bytes);
    const key = /^sec-websocket-key:\s*(\S+)\r?$/im.exec(request)?.[1];
    if (!key) throw new Error("WebSocket request has no handshake key");
    // The runtime validates synchronously, so prepare SHA-1 before sending the upgrade.
    const input = key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
    this.acceptInput = input;
    const digest = await crypto.subtle.digest("SHA-1", encoder.encode(input));
    if (!this.closed) accepts.set(input, btoa(String.fromCharCode(...new Uint8Array(digest))));
    return openFields(request);
  }

  startReading(): void {}
  end(): void { this.sending = this.sending.then(() => this.destroy()); }
  destroy(): void {
    if (this.closed) return;
    this.closed = true;
    connections.delete(this);
    if (this.acceptInput) accepts.delete(this.acceptInput);
    clearTimeout(this.timer);
    if (this.pinger !== undefined) clearInterval(this.pinger);
    this.port.removeEventListener("close", this.peerGone);
    this.queue.length = 0;
    this.taken.resolve();
    this.port.postMessage({ type: "end" });
    // The other end travels page, service worker, IDE page. WebKit terminates the process of a page that closes a port
    // whose other end is still in transit, so wait for an answer.
    if (this.answered) this.port.close();
    this.onClose?.();
  }
}

interface OpenFields { type: "open"; url: string; method: string; headers: [string, string][] }
/** The upgrade as fields. The IDE page supplies Host, Cookie and the socket's Origin itself. */
function openFields(request: string): OpenFields {
  const [start = "", ...lines] = request.split("\r\n");
  const [method = "GET", target = "/"] = start.split(" ");
  const headers = lines.flatMap((line): [string, string][] => {
    const at = line.indexOf(":");
    const name = line.slice(0, Math.max(at, 0)).trim();
    return name === "" || /^(?:host|origin|cookie)$/i.test(name) ? [] : [[name, line.slice(at + 1).trim()]];
  });
  return { type: "open", url: new URL(target, location.origin).href, method, headers };
}

/** A tunnel the page cannot hand to its service worker fails at once: the runtime reports error and close for -1. */
function connect(): number {
  const controller = navigator.serviceWorker.controller;
  if (!controller) return -1;
  const channel = new MessageChannel();
  try {
    controller.postMessage({ type: SW_SOCKET }, [channel.port2]);
  } catch {
    // A failed postMessage transfers nothing, so neither end is in transit.
    channel.port1.close();
    channel.port2.close();
    return -1;
  }
  const handle = nextStream++;
  streams.set(handle, channel.port1);
  return handle;
}

function previewHash(input: string) {
  return { digest: () => { const result = accepts.get(input); accepts.delete(input); return result; } };
}

// Only the byte transport and the runtime's Buffer/crypto adapters differ in a preview page.
const runtime = websocketFactory({
  primordials: { Boolean },
  web: { CloseEvent, DOMException, ErrorEvent, Event, EventTarget, MessageEvent },
  require: () => ({ Buffer: { from: bufferFrom } }),
  builtin: () => ({ createHash: () => ({ update: previewHash }) }),
  concatBytes,
  toUint8: (input: ArrayBuffer | ArrayBufferView) => input instanceof ArrayBuffer ? new Uint8Array(input) : new Uint8Array(input.buffer, input.byteOffset, input.byteLength),
  native: { hostConnect: connect },
});
const RuntimeWebSocket = runtime.clientClass(Connection);

/** The address for the runtime, or null for another host, which the browser's own WebSocket reaches. */
function tunnelUrl(input: string | URL): string | null {
  const url = new URL(String(input), location.href);
  if (url.host !== location.host || !["http:", "https:", "ws:", "wss:"].includes(url.protocol)) return null;
  // The transport is a port of messages, whatever the page itself was loaded with.
  url.protocol = "ws:";
  return url.href;
}

class PreviewWebSocket extends RuntimeWebSocket {
  static [Symbol.hasInstance](value: unknown): boolean {
    return value instanceof nativeWebSocket || value instanceof RuntimeWebSocket;
  }

  constructor(input: string | URL, protocols: string | string[] = []) {
    const target = tunnelUrl(input);
    if (!target) return new nativeWebSocket(input, protocols);
    super(target, protocols);
    Object.defineProperty(this, "url", { value: new URL(String(input), location.href).href.replace(/^http/, "ws") });
  }

  dispatchEvent(event: Event): boolean {
    const result = super.dispatchEvent(event);
    const handler = Reflect.get(this, `on${event.type}`);
    if (typeof handler !== "function") return result;
    try { handler.call(this, event); }
    catch (error) { queueMicrotask(() => { throw error; }); }
    return result;
  }

  close(code?: number, reason?: string): void {
    if (code !== undefined && code !== 1000 && (code < 3000 || code > 4999)) throw new DOMException("Invalid WebSocket close code", "InvalidAccessError");
    super.close(code, reason);
  }
}

Object.defineProperty(globalThis, "WebSocket", { value: PreviewWebSocket, configurable: true, writable: true });

addEventListener("pagehide", () => { for (const connection of connections) connection.destroy(); });

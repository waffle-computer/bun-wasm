import { afterEach, beforeAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { runInNewContext } from "node:vm";
import { join } from "node:path";

const encoder = new TextEncoder();
const websocketGuid = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
let script: string;

/** The client alone: the page's whole script needs a document. */
beforeAll(async () => {
  const websocket = join(import.meta.dir, "../../crates/bunwasm-runtime/src/js/websocket.ts");
  const result = await Bun.build({
    entrypoints: [join(import.meta.dir, "../src/preview-websocket-client.ts")], target: "browser", format: "iife",
    plugins: [{ name: "runtime-websocket", setup(build) {
      build.onResolve({ filter: /^bun-wasm:websocket$/ }, () => ({ path: "websocket", namespace: "runtime" }));
      build.onLoad({ filter: /.*/, namespace: "runtime" }, async () => ({ contents: `export default ${await Bun.file(websocket).text()}`, loader: "ts" }));
    } }],
  });
  script = await result.outputs[0]!.text();
});

interface PreviewSocket {
  readonly url: string;
  readonly protocol: string;
  readonly readyState: number;
  readonly bufferedAmount: number;
  send(data: string | Uint8Array): void;
  onopen: ((event: Event) => unknown) | null;
  onmessage: ((event: MessageEvent) => unknown) | null;
  onerror: ((event: Event) => unknown) | null;
  onclose: ((event: CloseEvent) => unknown) | null;
  close(code?: number, reason?: string): void;
}

type SocketConstructor = new(input: string | URL, protocols?: string | string[]) => PreviewSocket;
type Open = { type: "open"; url: string; method: string; headers: [string, string][] };

class Tunnel {
  private readonly opening = Promise.withResolvers<Open>();
  private readonly ended = Promise.withResolvers<void>();
  private readonly pinged = new Set<() => void>();
  private ponged: (() => void) | null = null;
  /** This end plays the IDE tab. */
  pings = 0;
  /** The bytes of each message of data that came. */
  readonly received: number[] = [];
  answersPings = true;

  constructor(readonly port: MessagePort) {
    port.onmessage = (event: MessageEvent<unknown>) => this.receive(event.data);
  }

  get open(): Promise<Open> { return this.opening.promise; }
  get end(): Promise<void> { return this.ended.promise; }

  /** The server's answer to the upgrade, as bytes. */
  async response(protocol?: string): Promise<Uint8Array> {
    const { headers } = await this.open;
    const key = headers.find(([name]) => name.toLowerCase() === "sec-websocket-key")?.[1];
    if (!key) throw new Error("Missing fixture handshake key");
    const accept = createHash("sha1").update(key + websocketGuid).digest("base64");
    const selected = protocol ? `sec-websocket-protocol: ${protocol}\r\n` : "";
    return encoder.encode(`HTTP/1.1 101 Switching Protocols\r\nupgrade: websocket\r\nconnection: Upgrade\r\nsec-websocket-accept: ${accept}\r\n${selected}\r\n`);
  }

  async accept(protocol?: string): Promise<void> {
    const chunk = await this.response(protocol);
    this.port.postMessage({ type: "accepted" });
    this.port.postMessage({ type: "data", chunk });
  }

  /** One unmasked text frame from the server. */
  sendText(text: string): void {
    this.port.postMessage({ type: "data", chunk: new Uint8Array([0x81, text.length].concat(Array.from(encoder.encode(text)))) });
  }

  async pingCount(count: number): Promise<void> {
    while (this.pings < count) await new Promise<void>(resolve => { const wake = () => { this.pinged.delete(wake); resolve(); }; this.pinged.add(wake); });
  }

  private ping(): void {
    this.pings++;
    if (this.answersPings) this.port.postMessage({ type: "pong" });
    for (const wake of Array.from(this.pinged)) wake();
  }

  reject(): void { this.port.postMessage({ type: "error" }); }

  /** Resolves once the page has handled every message posted to it before this call. */
  async flush(): Promise<void> {
    const pong = Promise.withResolvers<void>();
    this.ponged = pong.resolve;
    this.port.postMessage({ type: "ping" });
    await pong.promise;
  }

  private receive(message: unknown): void {
    if (!message || typeof message !== "object" || !("type" in message)) return;
    if (message.type === "data" && "chunk" in message && message.chunk instanceof Uint8Array) this.received.push(message.chunk.length);
    if (message.type === "open") this.opening.resolve(message as Open);
    if (message.type === "ping") this.ping();
    if (message.type === "pong") this.ponged?.();
    if (message.type !== "end") return;
    this.ended.resolve();
    this.port.close();
  }
}

class PreviewFixture {
  readonly tunnels: Tunnel[] = [];
  readonly routes: unknown[] = [];
  readonly nativeCalls: { input: string; protocols: string | string[] }[] = [];
  readonly context: { WebSocket: SocketConstructor; [key: string]: unknown };
  private pagehide: (() => void) | null = null;
  /** The interval timers the script started, run by hand: `null` once cleared. */
  readonly intervals: ((() => void) | null)[] = [];
  /** Handshake deadlines the script set, run by hand. Shorter timers run as usual. */
  readonly deadlines: { run: () => void; cleared: boolean }[] = [];
  /** The page's service worker; `controller` is null on a page it does not control. */
  readonly serviceWorker: { controller: { postMessage(message: unknown, transfer: MessagePort[]): void } | null } = { controller: { postMessage: (message: unknown, transfer: MessagePort[]) => {
    if (this.refuseRoutes) throw new DOMException("The tunnel port could not be transferred", "DataCloneError");
    this.routes.push(message);
    const port = transfer[0];
    if (!port) throw new Error("Missing fixture tunnel port");
    this.tunnels.push(new Tunnel(port));
  } } };
  /** When set, the service worker refuses each route the way a failed transfer throws. */
  refuseRoutes = false;
  /** Every tunnel port the script closed. */
  readonly closedPorts = new Set<MessagePort>();
  /** Every channel the script made, in order. */
  readonly channels: MessageChannel[] = [];

  constructor(origin: string) {
    const nativeCalls = this.nativeCalls;
    const NativeWebSocket = class extends EventTarget implements PreviewSocket {
      readonly url: string;
      readonly protocol = "";
      readyState = 0;
      onopen: ((event: Event) => unknown) | null = null;
      onmessage: ((event: MessageEvent) => unknown) | null = null;
      onerror: ((event: Event) => unknown) | null = null;
      onclose: ((event: CloseEvent) => unknown) | null = null;
      constructor(input: string | URL, protocols: string | string[] = []) {
        super();
        this.url = new URL(String(input), origin).href.replace(/^http/, "ws");
        nativeCalls.push({ input: String(input), protocols });
      }
      readonly bufferedAmount = 0;
      send(): void {}
      close(): void { this.readyState = 3; }
    };
    this.context = {
      WebSocket: NativeWebSocket,
      location: new URL(origin),
      navigator: { serviceWorker: this.serviceWorker },
      addEventListener: (type: string, listener: () => void) => { if (type === "pagehide") this.pagehide = listener; },
      URL, Headers, EventTarget, Event, MessageEvent, CloseEvent, ErrorEvent, DOMException, Blob,
      TextEncoder, TextDecoder, Uint8Array, ArrayBuffer, MessageChannel: this.recordingChannel(),
      crypto, btoa, queueMicrotask,
      setTimeout: (run: () => void, ms = 0) => {
        if (ms < 1_000) return setTimeout(run, ms);
        return { deadline: this.deadlines.push({ run, cleared: false }) - 1 };
      },
      clearTimeout: (id: unknown) => {
        if (id && typeof id === "object" && "deadline" in id && typeof id.deadline === "number") this.deadlines[id.deadline]!.cleared = true;
        else clearTimeout(id as ReturnType<typeof setTimeout>);
      },
      setInterval: (run: () => void) => this.intervals.push(run),
      clearInterval: (id: number | undefined) => { if (id !== undefined) this.intervals[id - 1] = null; },
    };
    runInNewContext(script, this.context);
  }

  private recordingChannel(): typeof MessageChannel {
    const { channels, closedPorts } = this;
    return class extends MessageChannel {
      constructor() {
        super();
        channels.push(this);
        for (const port of [this.port1, this.port2]) {
          const close = port.close.bind(port);
          port.close = () => { closedPorts.add(port); close(); };
        }
      }
    };
  }

  /** Runs every handshake deadline that is still pending. */
  expireDeadlines(): void {
    for (const deadline of this.deadlines.slice()) {
      if (deadline.cleared) continue;
      deadline.cleared = true;
      deadline.run();
    }
  }

  /** Lets every running interval timer fire once. */
  tick(): void {
    for (const run of this.intervals) run?.();
  }

  close(): void {
    this.pagehide?.();
    for (const tunnel of this.tunnels) tunnel.port.close();
  }
}

const ORIGIN = `https://${"a".repeat(52)}-5173-pv.waffleos.dev/`;
const SOCKET = `wss://${new URL(ORIGIN).host}/hmr?token=fixture`;

const fixtures: PreviewFixture[] = [];
afterEach(() => { for (const fixture of fixtures.splice(0)) fixture.close(); });

function fixture(origin = ORIGIN): PreviewFixture {
  const value = new PreviewFixture(origin);
  fixtures.push(value);
  return value;
}

function opened(socket: PreviewSocket): Promise<void> {
  return new Promise((resolve, reject) => {
    socket.onopen = () => resolve();
    socket.onerror = () => reject(new Error("Preview WebSocket failed to open"));
  });
}

function closed(socket: PreviewSocket): Promise<void> {
  return new Promise(resolve => { socket.onclose = () => resolve(); });
}

const addresses = [
  { name: "a secure origin", origin: ORIGIN, input: `wss://${new URL(ORIGIN).host}/?token=fixture`, path: "/?token=fixture" },
  { name: "an origin with a port", origin: "http://a-5173-pv.localhost:4179/some/page?x=1", input: "ws://a-5173-pv.localhost:4179/socket", path: "/socket" },
  { name: "a secure origin on the plain transport's port", origin: "https://a-4174-pv.example.test:80/", input: "wss://a-4174-pv.example.test:80/socket", path: "/socket" },
  { name: "an address of the page's own scheme", origin: ORIGIN, input: new URL("/hot", ORIGIN).href, path: "/hot" },
];

for (const { name, origin, input, path } of addresses) test(`an upgrade goes out as fields for ${name}`, async () => {
  const preview = fixture(origin);
  const socket = new preview.context.WebSocket(input, ["fixture-hmr"]);
  expect(preview.routes).toEqual([{ type: "bunwasm-preview-socket" }]);
  const tunnel = preview.tunnels[0]!;
  const { url, method, headers } = await tunnel.open;
  expect(url).toBe(new URL(path, origin).href);
  expect(method).toBe("GET");
  // The tab that shows the preview supplies these itself.
  expect(headers.filter(([header]) => /^(?:host|origin|cookie)$/i.test(header))).toEqual([]);
  expect(headers.map(([header, value]) => `${header.toLowerCase()}: ${value}`)).toContain("sec-websocket-protocol: fixture-hmr");
  expect(socket.url).toBe(input.replace(/^http/, "ws"));
  const open = opened(socket);
  await tunnel.accept("fixture-hmr");
  await open;
  expect(socket.protocol).toBe("fixture-hmr");
});

test("unrelated WebSockets retain the native constructor and never allocate a tunnel", () => {
  const preview = fixture();
  const socket = new preview.context.WebSocket("wss://example.com:8443/native", ["chat"]);
  expect(preview.nativeCalls).toEqual([{ input: "wss://example.com:8443/native", protocols: ["chat"] }]);
  expect(preview.tunnels).toHaveLength(0);
  expect(socket.url).toBe("wss://example.com:8443/native");
});

test("a refused preview connection settles its socket and tunnel port", async () => {
  const preview = fixture();
  const socket = new preview.context.WebSocket(SOCKET);
  const tunnel = preview.tunnels[0]!;
  await tunnel.open;
  const close = closed(socket);
  tunnel.reject();
  await close;
  await tunnel.end;
  expect(socket.readyState).toBe(3);
});

test("a tunnel the service worker cannot take fails the socket and closes both ends of its channel", async () => {
  const preview = fixture();
  preview.refuseRoutes = true;
  const socket = new preview.context.WebSocket(SOCKET);
  const events: string[] = [];
  socket.onerror = () => events.push("error");
  await closed(socket);
  events.push("close");
  expect(events).toEqual(["error", "close"]);
  expect(socket.readyState).toBe(3);
  const channel = preview.channels[0]!;
  expect(Array.from(preview.closedPorts)).toEqual([channel.port1, channel.port2]);
  // The refusal leaves the page able to open the next socket.
  preview.refuseRoutes = false;
  const next = new preview.context.WebSocket(SOCKET);
  const open = opened(next);
  await preview.tunnels[0]!.accept();
  await open;
});

test("a page without a service worker fails a preview socket at once", async () => {
  const preview = fixture();
  preview.serviceWorker.controller = null;
  const socket = new preview.context.WebSocket(SOCKET);
  let failed = false;
  socket.onerror = () => { failed = true; };
  await closed(socket);
  expect(failed).toBe(true);
  expect(preview.channels).toHaveLength(0);
});

test("closing during an upgrade disposes the tunnel port", async () => {
  const preview = fixture();
  const socket = new preview.context.WebSocket(SOCKET);
  const tunnel = preview.tunnels[0]!;
  await tunnel.open;
  const close = closed(socket);
  socket.close();
  await close;
  await tunnel.end;
  expect(socket.readyState).toBe(3);
});

async function openSocket(preview: PreviewFixture): Promise<{ socket: PreviewSocket; tunnel: Tunnel }> {
  const socket = new preview.context.WebSocket(SOCKET);
  const tunnel = preview.tunnels[0]!;
  const open = opened(socket);
  await tunnel.accept();
  await open;
  return { socket, tunnel };
}

/** Resolves once the page handled everything the tunnel sent before this call. */
function delivered(socket: PreviewSocket, tunnel: Tunnel): Promise<void> {
  return new Promise((resolve) => {
    socket.onmessage = () => resolve();
    tunnel.sendText("a");
  });
}

test("an open socket asks its IDE tab now and then, and stays open while the tab answers", async () => {
  const preview = fixture();
  expect(preview.intervals).toEqual([]);
  const { socket, tunnel } = await openSocket(preview);
  expect(preview.intervals.length).toBe(1);
  // Far more rounds than an unanswered socket survives.
  for (let round = 1; round <= 8; round++) {
    preview.tick();
    await tunnel.pingCount(round);
    await delivered(socket, tunnel);
  }
  expect(socket.readyState).toBe(1);
  expect(tunnel.pings).toBe(8);
  // The page goes away: its sockets end, and a closed socket stops asking.
  preview.close();
  expect(preview.intervals).toEqual([null]);
});

test("a socket whose IDE tab stopped answering fails after two unanswered pings and lets go of its port", async () => {
  const preview = fixture();
  const { socket, tunnel } = await openSocket(preview);
  preview.tick();
  await tunnel.pingCount(1);
  await delivered(socket, tunnel);
  // The tab crashed: the port stays open and silent, as it does in Firefox and Safari.
  tunnel.answersPings = false;
  const close = closed(socket);
  preview.tick();
  preview.tick();
  await tunnel.pingCount(3);
  expect(socket.readyState).toBe(1);
  preview.tick();
  await close;
  await tunnel.end;
  expect(socket.readyState).toBe(3);
  expect(tunnel.pings).toBe(3);
  expect(preview.intervals).toEqual([null]);
});

test("a socket whose IDE tab closed its port fails at once where the browser reports it", async () => {
  const preview = fixture();
  const { socket, tunnel } = await openSocket(preview);
  const close = closed(socket);
  tunnel.port.close();
  await close;
  expect(socket.readyState).toBe(3);
  expect(preview.intervals).toEqual([null]);
});

test("an upgrade a tab accepted and then dropped without a word fails at the handshake deadline", async () => {
  const preview = fixture();
  const socket = new preview.context.WebSocket(SOCKET, ["vite-hmr"]);
  const tunnel = preview.tunnels[0]!;
  await tunnel.open;
  // The serving tab took the tunnel, then its dev server stopped while ownership moved. Firefox and
  // Safari report nothing on the port, so only the deadline settles the attempt for Vite to retry.
  tunnel.port.postMessage({ type: "accepted" });
  await Bun.sleep(0);
  expect(socket.readyState).toBe(0);
  const close = closed(socket);
  preview.expireDeadlines();
  await close;
  await tunnel.end;
  expect(preview.tunnels).toHaveLength(1);
  expect(socket.readyState).toBe(3);
});

test("an upgrade header with non-ASCII bytes still opens the socket", async () => {
  const preview = fixture();
  const socket = new preview.context.WebSocket(SOCKET);
  const tunnel = preview.tunnels[0]!;
  const head = new TextDecoder().decode(await tunnel.response());
  const chunk = encoder.encode(head.replace("\r\n\r\n", "\r\nX-Name: 日本\r\n\r\n"));
  const open = opened(socket);
  tunnel.port.postMessage({ type: "data", chunk });
  await open;
});

test("a response whose header stalls fails at the handshake deadline", async () => {
  const preview = fixture();
  const socket = new preview.context.WebSocket(SOCKET);
  const tunnel = preview.tunnels[0]!;
  const response = await tunnel.response();
  tunnel.port.postMessage({ type: "data", chunk: response.slice(0, 12) });
  await tunnel.flush();
  expect(socket.readyState).toBe(0);
  expect(preview.intervals).toEqual([]);
  const close = closed(socket);
  preview.expireDeadlines();
  await close;
  expect(socket.readyState).toBe(3);
});

test("a complete response with a malformed header fails the socket instead of leaving it connecting", async () => {
  const preview = fixture();
  const socket = new preview.context.WebSocket(SOCKET);
  const tunnel = preview.tunnels[0]!;
  await tunnel.open;
  const failed = new Promise<void>(resolve => { socket.onerror = () => resolve(); });
  const close = closed(socket);
  tunnel.port.postMessage({ type: "data", chunk: encoder.encode("HTTP/1.1 101 Switching Protocols\r\nBad Name: x\r\n\r\n") });
  await failed;
  await close;
  await tunnel.end;
  expect(socket.readyState).toBe(3);
});

test("a response header split across chunks opens the socket and ends the deadline", async () => {
  const preview = fixture();
  const socket = new preview.context.WebSocket(SOCKET);
  const tunnel = preview.tunnels[0]!;
  const response = await tunnel.response();
  const open = opened(socket);
  // The split falls inside the blank line that ends the header.
  tunnel.port.postMessage({ type: "data", chunk: response.slice(0, response.length - 2) });
  await Bun.sleep(0);
  expect(socket.readyState).toBe(0);
  tunnel.port.postMessage({ type: "data", chunk: response.slice(response.length - 2) });
  await open;
  preview.expireDeadlines();
  await delivered(socket, tunnel);
  expect(socket.readyState).toBe(1);
});

test("the server's answer, not the tab's acceptance, ends the handshake deadline", async () => {
  const preview = fixture();
  const socket = new preview.context.WebSocket(SOCKET);
  const tunnel = preview.tunnels[0]!;
  const open = opened(socket);
  tunnel.port.postMessage({ type: "accepted" });
  await tunnel.accept();
  await open;
  preview.expireDeadlines();
  await delivered(socket, tunnel);
  expect(socket.readyState).toBe(1);
});

test("a socket answers its tab's pings", async () => {
  const { tunnel } = await openSocket(fixture());
  await tunnel.flush();
});

test("a server that takes nothing gets no more than a quarter of a mebibyte, and the rest as it takes", async () => {
  const { socket, tunnel } = await openSocket(fixture());
  const sent = 16, bytes = 65_536;
  for (let i = 0; i < sent; i++) socket.send(new Uint8Array(bytes));
  await tunnel.flush();
  const first = tunnel.received.length;
  expect(tunnel.received.reduce((sum, length) => sum + length, 0)).toBeLessThanOrEqual(256 * 1024);
  expect(first).toBeGreaterThan(1);
  expect(socket.bufferedAmount).toBeGreaterThan(sent * bytes);
  tunnel.port.postMessage({ type: "pull" });
  await tunnel.flush();
  expect(tunnel.received).toHaveLength(first + 1);
  while (tunnel.received.length < sent) {
    tunnel.port.postMessage({ type: "pull" });
    await tunnel.flush();
  }
  expect(socket.readyState).toBe(1);
});

test("a message that is larger than all that may wait goes alone", async () => {
  const { socket, tunnel } = await openSocket(fixture());
  socket.send(new Uint8Array(1));
  socket.send(new Uint8Array(512 * 1024));
  await tunnel.flush();
  expect(tunnel.received).toHaveLength(1);
  tunnel.port.postMessage({ type: "pull" });
  await tunnel.flush();
  expect(tunnel.received).toHaveLength(2);
});

import { expect, test } from "bun:test";
import {
  COOKIE_PATH, IDE_ONLY_MESSAGE, OWN_PAGE_ATTRIBUTE, RELAY_INSPECT_QUERY, RELAY_PATH, SHIM_PATH, SW_ATTACH, SW_COOKIES, SW_COOKIES_ACK, SW_NEED_PORT, SW_PATH, SW_SHIM, SW_SOCKET,
  MAX_EXCHANGES, type SessionReply, type SessionRequest,
} from "../src/preview-origin/protocol";
import { insertAfterDoctype } from "../src/preview-html";
import { createPreviewOriginServiceWorker, withoutFrameAncestors, type OriginClient } from "../src/preview-origin/sw-core";

const ORIGIN = `https://${"a".repeat(52)}-5173-pv.waffleos.dev`;
const IDE = "https://bun.waffleos.dev";

/** The IDE page's end of an attached port: it records requests and answers them by hand. */
class Ide {
  readonly requests: SessionRequest[] = [];
  readonly ports: MessagePort[] = [];
  private readonly waiters = new Set<() => void>();
  /** `answer`: what a live listener (`cookies`) or a replaced one (`detach`) says once the worker holds the port. */
  constructor(readonly port: MessagePort, answer: "cookies" | "detach" = "cookies") {
    port.onmessage = (event: MessageEvent<SessionRequest>) => {
      this.requests.push(event.data);
      this.ports.push(...event.ports);
      if (event.data.t === "attached") this.reply(answer === "cookies" ? { t: "cookies", cookies: [] } : { t: "detach" });
      for (const wake of Array.from(this.waiters)) wake();
    };
  }
  reply(message: SessionReply, transfer: Transferable[] = []): void { this.port.postMessage(message, transfer); }
  async next<T extends SessionRequest["t"]>(kind: T, skip = 0): Promise<Extract<SessionRequest, { t: T }>> {
    for (;;) {
      const found = this.requests.filter((request): request is Extract<SessionRequest, { t: T }> => request.t === kind)[skip];
      if (found) return found;
      await new Promise<void>(resolve => {
        const wake = () => { this.waiters.delete(wake); resolve(); };
        this.waiters.add(wake);
      });
    }
  }
}

interface FakeClient extends OriginClient { readonly messages: unknown[] }

function setup(options: { relays?: number; ideOrigins?: string[]; attachWaitMs?: number; idleCheckMs?: number; userAgent?: string } = {}) {
  const clients = new Map<string, FakeClient>();
  const client = (id: string, url: string): FakeClient => {
    const item: FakeClient = { id, url, messages: [], postMessage(message) { item.messages.push(message); } };
    clients.set(id, item);
    return item;
  };
  const relays = Array.from({ length: options.relays ?? 1 }, (_, index) => client(`relay-${index}`, `${ORIGIN}${RELAY_PATH}`));
  const page = client("page", `${ORIGIN}/`);
  const worker = createPreviewOriginServiceWorker({
    origin: ORIGIN,
    clients: { get: async id => clients.get(id), matchAll: async () => Array.from(clients.values()) },
    shimScript: "/* shim */",
    ideOrigins: options.ideOrigins ?? [IDE],
    userAgent: options.userAgent ?? "TestAgent/1",
    attachWaitMs: options.attachWaitMs ?? 2_000,
    idleCheckMs: options.idleCheckMs,
    pingTimeoutMs: 200,
    cookieAckMs: 200,
  });
  const attach = (relay = relays[0]!, answer: "cookies" | "detach" = "cookies"): Ide => {
    const channel = new MessageChannel();
    const ide = new Ide(channel.port1, answer);
    worker.message({ data: { type: SW_ATTACH }, ports: [channel.port2], source: relay });
    return ide;
  };
  return { worker, clients, relays, page, attach };
}

interface FakeRequest { method?: string; headers?: [string, string][]; mode?: string; destination?: string; credentials?: string; referrer?: string; body?: string; signal?: AbortSignal }

function request(path: string, init: FakeRequest = {}): Request {
  const body = init.body === undefined ? null : new TextEncoder().encode(init.body);
  return {
    url: path.startsWith("http") ? path : `${ORIGIN}${path}`,
    method: init.method ?? "GET",
    headers: new Headers(init.headers ?? []),
    mode: init.mode ?? "cors",
    destination: init.destination ?? "",
    credentials: init.credentials ?? "same-origin",
    referrer: init.referrer ?? "",
    signal: init.signal ?? new AbortController().signal,
    arrayBuffer: async () => body!.buffer,
  } as unknown as Request;
}

const bytes = (value: string) => new TextEncoder().encode(value);

/** Answers like Waffle's dispatcher: one body chunk per pull credit, which arrives once the page reads. */
function respond(ide: Ide, id: number, headers: [string, string][], body: (string | Uint8Array<ArrayBuffer>)[], status = 200): void {
  const credits = ide.requests.filter(item => item.t === "input").length;
  void (async () => {
    ide.reply({ t: "output", id, output: { type: "accepted" } });
    ide.reply({ t: "output", id, output: { type: "head", status, statusText: "OK", headers } });
    for (const [index, chunk] of body.entries()) {
      const data = typeof chunk === "string" ? bytes(chunk) : chunk;
      ide.reply({ t: "output", id, output: { type: "data", chunk: data } }, [data.buffer]);
      await ide.next("input", credits + index);
    }
    ide.reply({ t: "output", id, output: { type: "end" } });
    ide.reply({ t: "finish", id });
  })();
}

test("only the relay page may attach a port, and the worker confirms it on the port itself", async () => {
  const { worker, page, attach } = setup();
  const stray = new MessageChannel();
  worker.message({ data: { type: SW_ATTACH }, ports: [stray.port2], source: page });
  worker.message({ data: { type: SW_ATTACH }, ports: [stray.port2], source: null });
  // The relay page mounted only to look at frames carries no port either.
  worker.message({ data: { type: SW_ATTACH }, ports: [stray.port2], source: { id: "inspector", url: `${ORIGIN}${RELAY_PATH}${RELAY_INSPECT_QUERY}` } });
  expect(worker.attachments.length).toBe(0);
  const ide = attach();
  expect(await ide.next("attached")).toEqual({ t: "attached" });
  expect(worker.attachments.length).toBe(1);
  stray.port1.close();
  ide.port.close();
});

test("whether the shim tag is written under an upgraded http source follows the browser the worker runs in", async () => {
  // `https://<host>:80` on this https origin: only Gecko runs the script, and an unknown browser gets no tag.
  const policy = `script-src https://${new URL(ORIGIN).hostname}:80`;
  const agents: [string, boolean][] = [
    ["Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/140.0.0.0 Safari/537.36", false],
    ["Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.4 Safari/605.1.15", false],
    ["Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0", true],
    ["TestAgent/1", false],
  ];
  for (const [userAgent, written] of agents) {
    const { worker, attach } = setup({ userAgent });
    const ide = attach();
    const pending = worker.fetch(request("/", { mode: "navigate", destination: "iframe" }), "")!;
    const open = await ide.next("open");
    respond(ide, open.id, [["content-type", "text/html"], ["content-security-policy", policy]], ["<!doctype html><p>page</p>"]);
    expect((await (await pending).text()).includes(SHIM_PATH)).toBe(written);
    ide.port.close();
  }
});

test("a relay page that only looks at frames is never asked for a port, and the worker's own answer is marked as its own", async () => {
  const { worker, clients } = setup({ relays: 0 });
  const inspector = { id: "inspector", url: `${ORIGIN}${RELAY_PATH}${RELAY_INSPECT_QUERY}`, messages: [] as unknown[], postMessage(message: unknown) { inspector.messages.push(message); } };
  clients.set(inspector.id, inspector);
  // No relay that carries ports is there, so the answer comes at once, not after the wait for one.
  const framed = await worker.fetch(request("/", { mode: "navigate", destination: "iframe" }), "")!;
  expect(framed.status).toBe(503);
  expect(inspector.messages).toEqual([]);
  // The relay page tells the worker's error page from the server's document by this attribute (frame-watch.ts).
  expect(await framed.text()).toStartWith(`<!doctype html><html ${OWN_PAGE_ATTRIBUTE}><meta charset="utf-8"><title>Preview unavailable</title>`);
  // Like the relay proper, it is no page of the app: nothing it posts opens a socket.
  const channel = new MessageChannel();
  const received: unknown[] = [];
  channel.port1.onmessage = (event: MessageEvent<unknown>) => { received.push(event.data); };
  worker.message({ data: { type: SW_SOCKET }, ports: [channel.port2], source: inspector });
  await Bun.sleep(20);
  expect(received).toEqual([]);
  channel.port1.close();
});

test("a request crosses unchanged, with the headers a service worker cannot see restored and none it must not send", async () => {
  const { worker, attach } = setup();
  const ide = attach();
  const pending = worker.fetch(request("/api/items?page=2", {
    method: "POST", body: "payload", referrer: `${ORIGIN}/list`, destination: "", mode: "cors",
    headers: [["content-type", "text/plain"], ["cookie", "forged=1"], ["host", "evil.dev"], ["accept-encoding", "br"]],
  }), "page")!;
  const open = await ide.next("open");
  expect(open.url).toBe(`${ORIGIN}/api/items?page=2`);
  expect(open.method).toBe("POST");
  expect(open.credentials).toBe("include");
  expect(new TextDecoder().decode(open.body!)).toBe("payload");
  expect(Object.fromEntries(open.headers)).toEqual({
    "content-type": "text/plain", origin: ORIGIN, referer: `${ORIGIN}/list`, "user-agent": "TestAgent/1", "sec-fetch-dest": "empty", "sec-fetch-mode": "cors",
  });
  respond(ide, open.id, [["content-type", "application/json"], ["set-cookie", "leak=1"], ["x-app", "yes"], ["connection", "close"]], ['{"ok":', "true}"]);
  const response = await pending;
  expect(response.status).toBe(200);
  expect(response.headers.get("x-app")).toBe("yes");
  expect(response.headers.has("set-cookie")).toBe(false);
  expect(response.headers.has("connection")).toBe(false);
  expect(await response.text()).toBe('{"ok":true}');
  ide.port.close();
});

test("a framed HTML navigation gets the shim, the cookies script may see, and the headers its embedder needs", async () => {
  const { worker, attach } = setup();
  const ide = attach();
  await ide.next("attached");
  ide.reply({ t: "cookies", cookies: [{ name: "theme", value: 'da"rk<', path: "/", expires: null, secure: false }] });
  const pending = worker.fetch(request("/dashboard", { mode: "navigate", destination: "iframe", credentials: "include" }), "")!;
  const open = await ide.next("open");
  expect(Object.fromEntries(open.headers)["sec-fetch-dest"]).toBe("iframe");
  respond(ide, open.id, [
    ["content-type", "text/html; charset=utf-8"], ["x-frame-options", "DENY"],
    ["content-security-policy", "default-src 'self'; frame-ancestors 'none'"], ["cross-origin-resource-policy", "same-origin"],
  ], ["<!DOCTYPE html><html><head><script>first()</script>", "</head></html>"]);
  const response = await pending;
  const text = await response.text();
  expect(text).toStartWith(`<!DOCTYPE html><script src="${SHIM_PATH}" data-bunwasm-preview="shim" data-cookies="[{&quot;name&quot;:&quot;theme&quot;,&quot;value&quot;:&quot;da\\&quot;rk&lt;&quot;`);
  expect(text).toEndWith("<html><head><script>first()</script></head></html>");
  expect(response.headers.get("cross-origin-embedder-policy")).toBe("require-corp");
  expect(response.headers.get("cross-origin-resource-policy")).toBe("cross-origin");
  expect(response.headers.has("x-frame-options")).toBe(false);
  expect(response.headers.get("content-security-policy")).toBe(`default-src 'self', frame-ancestors ${IDE}`);
  ide.port.close();
});

test("a top-level visit is told to use the IDE and reaches nothing, even with a live IDE tab attached", async () => {
  const { worker, attach } = setup();
  const ide = attach();
  await ide.next("attached");
  const target = new URL(COOKIE_PATH, ORIGIN);
  target.searchParams.set("line", "planted=1; Path=/");
  for (const path of ["/", "/account/secret?x=1", SHIM_PATH, target.href]) {
    for (const method of ["GET", "POST", "HEAD"]) {
      const response = await worker.fetch(request(path, { method, mode: "navigate", destination: "document", credentials: "include", body: method === "POST" ? "a=1" : undefined }), "")!;
      expect(response.status).toBe(403);
      expect(response.headers.get("content-type")).toStartWith("text/html");
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(response.headers.get("content-security-policy")).toBe("default-src 'none'; frame-ancestors 'none'");
      const text = await response.text();
      expect(text).toBe(method === "HEAD" ? "" : `<!doctype html><html ${OWN_PAGE_ATTRIBUTE}><meta charset="utf-8"><title>Preview</title><body><p role="status">${IDE_ONLY_MESSAGE}</p></body>`);
    }
  }
  // A frame of the same pages is the app's, and is served.
  const framed = worker.fetch(request("/account/secret?x=1", { mode: "navigate", destination: "iframe" }), "")!;
  const open = await ide.next("open");
  respond(ide, open.id, [["content-type", "text/html"]], ["<!doctype html><p>framed</p>"]);
  expect(await (await framed).text()).toContain("<p>framed</p>");
  // Nothing of the top-level visits crossed: no request, no cookie write.
  expect(ide.requests.filter(item => item.t === "open").length).toBe(1);
  expect(ide.requests.some(item => item.t === "cookie")).toBe(false);
  ide.port.close();
});

test("a fetched HTML fragment keeps the app's own headers and bytes", async () => {
  const { worker, attach } = setup();
  const ide = attach();
  const fragment = worker.fetch(request("/fragment"), "page")!;
  const open = await ide.next("open");
  ide.reply({ t: "output", id: open.id, output: { type: "head", status: 200, statusText: "OK", headers: [["content-type", "text/html"], ["x-frame-options", "DENY"]] } });
  const data = bytes("<p>fragment</p>");
  ide.reply({ t: "output", id: open.id, output: { type: "data", chunk: data } }, [data.buffer]);
  ide.reply({ t: "output", id: open.id, output: { type: "end" } });
  const response = await fragment;
  expect(response.headers.get("x-frame-options")).toBe("DENY");
  expect(response.headers.has("cross-origin-embedder-policy")).toBe(false);
  expect(await response.text()).toBe("<p>fragment</p>");
  ide.port.close();
});

test("a dedicated worker's script gets the embedder policy its isolated page demands, and nothing else of the frame rules", async () => {
  const { worker, attach } = setup();
  const ide = attach();
  const kept: [string, string][] = [["content-type", "text/javascript"], ["x-frame-options", "DENY"], ["content-security-policy", "script-src 'self'; frame-ancestors 'none'"]];
  const cases: [string, string | null, string | null][] = [
    ["worker", null, "require-corp"],
    ["worker", "unsafe-none", "require-corp"],
    ["worker", "credentialless", "credentialless"],
    ["script", null, null],
    ["sharedworker", null, null],
  ];
  for (const [index, [destination, sent, expected]] of cases.entries()) {
    const pending = worker.fetch(request("/worker.js", { destination, mode: "same-origin" }), "page")!;
    const open = await ide.next("open", index);
    respond(ide, open.id, sent === null ? kept : kept.concat([["cross-origin-embedder-policy", sent]]), ["postMessage('hi')"]);
    const response = await pending;
    expect(response.headers.get("cross-origin-embedder-policy")).toBe(expected);
    for (const [name, value] of kept) expect(response.headers.get(name)).toBe(value);
    expect(response.headers.has("cross-origin-resource-policy")).toBe(false);
    expect(await response.text()).toBe("postMessage('hi')");
  }
  ide.port.close();
});

/** A worker whose IDE has no exchange left: `held` are the answers of the requests that took them all. */
async function fullIde() {
  const { worker, page, attach } = setup();
  const ide = attach();
  const held = Array.from({ length: MAX_EXCHANGES }, (_, index) => worker.fetch(request(`/held-${index}`), "page")!);
  await ide.next("open", MAX_EXCHANGES - 1);
  const opened = () => ide.requests.filter(item => item.t === "open").map(item => new URL(item.url).pathname).slice(MAX_EXCHANGES);
  const finish = async (index: number) => {
    const { id } = await ide.next("open", index);
    ide.reply({ t: "output", id, output: { type: "head", status: 200, statusText: "OK", headers: [] } });
    ide.reply({ t: "output", id, output: { type: "end" } });
    ide.reply({ t: "finish", id });
  };
  return { worker, page, ide, held, opened, finish };
}

test("requests over the IDE's exchange limit are sent once each, in order, as the IDE frees its slots", async () => {
  const { worker, ide, held, opened, finish } = await fullIde();
  const paths = ["/one", "/two", "/three", "/four"];
  const waiting = paths.map(path => worker.fetch(request(path, { method: "POST", body: path }), "page")!);
  // The first response is complete, but the IDE still holds its exchange: one more request now would be its 257th.
  const first = await ide.next("open", 0);
  ide.reply({ t: "output", id: first.id, output: { type: "head", status: 200, statusText: "OK", headers: [] } });
  ide.reply({ t: "output", id: first.id, output: { type: "end" } });
  expect((await held[0]!).status).toBe(200);
  await Bun.sleep(20);
  expect(opened()).toEqual([]);
  ide.reply({ t: "finish", id: first.id });
  await ide.next("open", MAX_EXCHANGES);
  await Bun.sleep(20);
  expect(opened()).toEqual(["/one"]);
  for (const index of [1, 2, 3]) await finish(index);
  for (const [index, path] of paths.entries()) {
    const open = await ide.next("open", MAX_EXCHANGES + index);
    expect(new URL(open.url).pathname).toBe(path);
    expect(new TextDecoder().decode(open.body!)).toBe(path);
    respond(ide, open.id, [], [`answer to ${path}`]);
    expect(await (await waiting[index]!).text()).toBe(`answer to ${path}`);
  }
  expect(opened()).toEqual(paths);
  ide.port.close();
});

test("a request that waits for a slot holds back no cookie write and no socket, so a stream that needs the socket ends", async () => {
  const { worker, page, ide, held, opened, finish } = await fullIde();
  const waiting = worker.fetch(request("/waiting"), "page")!;
  const target = new URL(COOKIE_PATH, ORIGIN);
  target.searchParams.set("line", "client=1; Path=/");
  const write = worker.fetch(request(target.href), "page")!;
  const channel = new MessageChannel();
  worker.message({ data: { type: SW_SOCKET }, ports: [channel.port2], source: page });
  const cookie = await ide.next("cookie");
  ide.reply({ t: "cookies", id: cookie.id, cookies: [] });
  expect((await write).status).toBe(200);
  await ide.next("socket");
  expect(opened()).toEqual([]);
  // The server ends this stream because the socket opened. Its slot then goes to the request that waited.
  await finish(7);
  expect(await (await held[7]!).text()).toBe("");
  respond(ide, (await ide.next("open", MAX_EXCHANGES)).id, [], ["waited"]);
  expect(await (await waiting).text()).toBe("waited");
  channel.port1.close();
  ide.port.close();
});

test("a waiting request that is aborted leaves at once, alone or with every request of a closed page", async () => {
  const { worker, ide, opened, finish } = await fullIde();
  const single = new AbortController();
  const closedPage = new AbortController();
  const aborted = worker.fetch(request("/aborted", { signal: single.signal }), "page")!;
  const closed = ["/closed-1", "/closed-2"].map(path => worker.fetch(request(path, { signal: closedPage.signal }), "other")!);
  const live = worker.fetch(request("/live"), "page")!;
  await Bun.sleep(20);
  // Every slot stays taken: nothing but the abort itself answers these.
  single.abort();
  expect((await aborted).status).toBe(503);
  expect(worker.attachments[0]!.waiting.size).toBe(3);
  closedPage.abort();
  expect((await Promise.all(closed)).map(response => response.status)).toEqual([503, 503]);
  expect(worker.attachments[0]!.waiting.size).toBe(1);
  expect(opened()).toEqual([]);
  await finish(0);
  respond(ide, (await ide.next("open", MAX_EXCHANGES)).id, [], ["live"]);
  expect(await (await live).text()).toBe("live");
  expect(opened()).toEqual(["/live"]);
  ide.port.close();
});

test("requests that wait for a slot fail at once with the port, like those in flight, and are not sent anywhere", async () => {
  const { worker, ide, held, opened } = await fullIde();
  const waiting = ["/one", "/two"].map(path => worker.fetch(request(path), "page")!);
  await Bun.sleep(20);
  ide.reply({ t: "detach" });
  const failed = await Promise.all(waiting.concat(held));
  expect(new Set(failed.map(item => item.status))).toEqual(new Set([502]));
  expect(await failed[0]!.text()).toContain("disconnected");
  expect(opened()).toEqual([]);
  ide.port.close();
});

test("requests that wait for a slot fail when the IDE tab went away without a word", async () => {
  const { worker, clients, relays, attach } = setup({ idleCheckMs: 50 });
  const ide = attach();
  const held = Array.from({ length: MAX_EXCHANGES }, () => worker.fetch(request("/held"), "page")!);
  await ide.next("open", MAX_EXCHANGES - 1);
  const waiting = worker.fetch(request("/waiting"), "page")!;
  await Bun.sleep(20);
  clients.delete(relays[0]!.id);
  expect((await waiting).status).toBe(502);
  expect((await held[0]!).status).toBe(502);
  ide.port.close();
});

async function compressed(value: string): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await new Response(new Blob([value]).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer());
}

test("a gzip answer is decoded for the page, and a gzip document gets the page script like any other", async () => {
  const { worker, attach } = setup();
  const ide = attach();
  const halves = (value: Uint8Array<ArrayBuffer>) => [value.slice(0, 7), value.slice(7)];
  const fetched = worker.fetch(request("/data.json"), "page")!;
  respond(ide, (await ide.next("open")).id, [["content-type", "application/json"], ["content-encoding", "GZIP"]], halves(await compressed('{"hello":"world"}')));
  expect(await (await fetched).json()).toEqual({ hello: "world" });

  const framed = worker.fetch(request("/", { mode: "navigate", destination: "iframe" }), "")!;
  respond(ide, (await ide.next("open", 1)).id, [["content-type", "text/html"], ["content-encoding", "gzip"]], halves(await compressed("<!doctype html><p>page</p>")));
  const page = await framed;
  expect(page.headers.has("content-encoding")).toBe(false);
  expect(await page.text()).toMatch(new RegExp(`^<!doctype html><script src="${SHIM_PATH}"[^>]*></script><p>page</p>$`));

  // No browser is sure to decode another encoding, so its bytes and its header stay together.
  const other = worker.fetch(request("/other", { mode: "navigate", destination: "iframe" }), "")!;
  respond(ide, (await ide.next("open", 2)).id, [["content-type", "text/html"], ["content-encoding", "br"]], ["as sent"]);
  expect((await other).headers.get("content-encoding")).toBe("br");
  expect(await (await other).text()).toBe("as sent");
  ide.port.close();
});

test("a gzip answer without a body is empty, however the server framed it", async () => {
  const { worker, attach } = setup();
  const ide = attach();
  const framings: [string, string][] = [["content-length", "0"], ["transfer-encoding", "chunked"], ["connection", "close"]];
  for (const [index, framing] of framings.entries()) {
    const empty = worker.fetch(request(`/empty-${index}`), "page")!;
    respond(ide, (await ide.next("open", index)).id, [["content-encoding", "gzip"], framing], []);
    expect(await (await empty).text()).toBe("");
  }
  ide.port.close();
});

test("a cancelled gzip answer ends its exchange", async () => {
  const { worker, attach } = setup();
  const ide = attach();
  const fetched = worker.fetch(request("/endless"), "page")!;
  const open = await ide.next("open");
  ide.reply({ t: "output", id: open.id, output: { type: "accepted" } });
  ide.reply({ t: "output", id: open.id, output: { type: "head", status: 200, statusText: "OK", headers: [["content-encoding", "gzip"]] } });
  const chunk = (await compressed("first".repeat(100))).slice(0, 12);
  ide.reply({ t: "output", id: open.id, output: { type: "data", chunk } }, [chunk.buffer]);
  expect((await ide.next("input")).input).toEqual({ type: "pull" });
  await (await fetched).body!.cancel();
  expect((await ide.next("input", 1)).input).toEqual({ type: "end" });
  ide.port.close();
});

test("a request aborted while it waits for an attachment opens nothing and holds no exchange slot", async () => {
  const { worker, relays, attach } = setup();
  const aborted = new AbortController();
  const upload = new AbortController();
  // Both wait: the worker has no port yet and asks the relay frame for one.
  const cancelled = worker.fetch(request("/cancelled", { signal: aborted.signal }), "page")!;
  const cancelledUpload = worker.fetch(request("/cancelled-upload", { method: "POST", body: "payload", signal: upload.signal }), "page")!;
  const kept = worker.fetch(request("/kept"), "page")!;
  await Bun.sleep(20);
  expect(relays[0]!.messages).toEqual([{ type: SW_NEED_PORT }]);
  aborted.abort();
  upload.abort();
  const ide = attach();
  const open = await ide.next("open");
  expect(open.url).toBe(`${ORIGIN}/kept`);
  respond(ide, open.id, [], ["kept"]);
  expect(await (await kept).text()).toBe("kept");
  expect((await cancelled).status).toBe(503);
  expect((await cancelledUpload).status).toBe(503);
  await Bun.sleep(20);
  // The guest saw one connection: no `open` for the cancelled requests, and no `end` for an exchange that never was.
  expect(ide.requests.filter(item => item.t === "open").map(item => new URL(item.url).pathname)).toEqual(["/kept"]);
  expect(ide.requests.filter(item => item.t === "input" && item.input.type === "end")).toEqual([]);
  expect(worker.attachments.length).toBe(1);
  expect(worker.attachments[0]!.exchanges.size).toBe(0);
  ide.port.close();
});

test("a request aborted after it opened ends its exchange once and frees the slot", async () => {
  const { worker, attach } = setup();
  const ide = attach();
  const controller = new AbortController();
  const pending = worker.fetch(request("/slow", { signal: controller.signal }), "page")!;
  const open = await ide.next("open");
  expect(worker.attachments[0]!.exchanges.size).toBe(1);
  controller.abort();
  expect((await pending).status).toBe(502);
  expect(await ide.next("input")).toEqual({ t: "input", id: open.id, input: { type: "end" } });
  expect(worker.attachments[0]!.exchanges.size).toBe(0);
  ide.port.close();
});

test("the shim tag passes every policy of the response or is left out, names the IDE's wrapper page, and a document that is not HTML crosses untouched", async () => {
  const { worker, attach } = setup();
  const ide = attach();
  await ide.next("attached");
  const wrapper = `${IDE}/sandbox/preview-frame.html?preview-origin=https%3A%2F%2Fwaffleos.dev&url=${encodeURIComponent(`${ORIGIN}/`)}&x="<`;
  ide.reply({ t: "cookies", cookies: [], wrapper });
  // What the shim tag carries: a nonce, none, or no tag at all (null) when a policy would block it.
  const policies: [string | string[], string | null][] = [
    ["script-src 'nonce-r4nd0m+/=' 'strict-dynamic'; object-src 'none'", ` nonce="r4nd0m+/="`],
    ["default-src 'none'; script-src-elem 'nonce-abc_-123'; script-src 'nonce-other'", ` nonce="abc_-123"`],
    ["default-src 'nonce-fallback'", ` nonce="fallback"`],
    ["script-src 'self'; style-src 'nonce-style'", ""],
    // Layered policies: a proxy's same-origin policy with its own nonce, and the app's nonce-only policy.
    ["script-src 'self' 'nonce-proxy', script-src 'nonce-app' 'strict-dynamic'", ` nonce="app"`],
    [["script-src 'nonce-app'", "script-src 'self' 'nonce-proxy'; img-src *"], ` nonce="app"`],
    ["script-src 'nonce-one' 'nonce-both', default-src 'nonce-both' 'nonce-two'", ` nonce="both"`],
    // No one tag passes these: none is written, and nobody's policy is widened.
    ["script-src 'nonce-proxy', script-src 'nonce-app'", null],
    ["script-src 'none'", null],
    ["script-src 'sha256-RFWPLDbv2BY+rCkDzsE+0fr8ylGr2R2faWMhq4lfEQc='", null],
    ["script-src 'nonce-bad\"><script>x()</script>'", null],
  ];
  for (const [index, [policy, attribute]] of policies.entries()) {
    const pending = worker.fetch(request(`/page-${index}`, { mode: "navigate", destination: "iframe" }), "")!;
    const open = await ide.next("open", index);
    const policyHeaders = [policy].flat().map((value): [string, string] => ["content-security-policy", value]);
    respond(ide, open.id, policyHeaders.concat([["content-type", "text/html"]]), ["<!doctype html><p>page</p>"]);
    const response = await pending;
    const text = await response.text();
    // The app's policies cross as they came, apart from frame-ancestors.
    expect(response.headers.get("content-security-policy")).toBe(`${[policy].flat().join(", ")}, frame-ancestors ${IDE}`);
    if (attribute === null) expect(text).toBe("<!doctype html><p>page</p>");
    else expect(text).toStartWith(`<!doctype html><script src="${SHIM_PATH}"${attribute} data-bunwasm-preview="shim" data-wrapper="${IDE}/sandbox/preview-frame.html?preview-origin=https%3A%2F%2Fwaffleos.dev&amp;url=`);
    if (attribute !== null) expect(text).toContain(`&amp;x=&quot;&lt;" data-cookies="[]"></script><p>page</p>`);
  }
  // Plain text has nowhere to put a script: it is the server's bytes, and the frame's embedder settles it (RootPreviews.watchFrame).
  const plain = worker.fetch(request("/notes.txt", { mode: "navigate", destination: "iframe" }), "")!;
  const open = await ide.next("open", policies.length);
  respond(ide, open.id, [["content-type", "text/plain; charset=utf-8"]], ["<!doctype html> is not markup here"]);
  const response = await plain;
  expect(await response.text()).toBe("<!doctype html> is not markup here");
  expect(response.headers.get("cross-origin-embedder-policy")).toBe("require-corp");
  ide.port.close();
});

test("a worker that restarted without its port asks the relay frames and serves once one arrives", async () => {
  const { worker, relays, attach } = setup({ relays: 2 });
  const pending = worker.fetch(request("/after-restart"), "page")!;
  await Bun.sleep(20);
  for (const relay of relays) expect(relay.messages).toEqual([{ type: SW_NEED_PORT }]);
  const ide = attach(relays[1]);
  const open = await ide.next("open");
  expect(open.url).toBe(`${ORIGIN}/after-restart`);
  respond(ide, open.id, [["content-type", "text/plain"]], ["recovered"]);
  expect(await (await pending).text()).toBe("recovered");
  ide.port.close();
});

test("with no IDE tab to ask, the worker answers for itself and never falls back to the network", async () => {
  const { worker, clients } = setup({ relays: 0 });
  const api = await worker.fetch(request("/api"), "page")!;
  expect(api.status).toBe(503);
  expect(api.headers.get("content-type")).toStartWith("text/plain");
  const framed = await worker.fetch(request("/", { mode: "navigate", destination: "iframe" }), "")!;
  expect(framed.status).toBe(503);
  expect(framed.headers.get("content-security-policy")).toContain(`frame-ancestors ${IDE}`);
  expect(framed.headers.get("cross-origin-embedder-policy")).toBe("require-corp");
  const html = await framed.text();
  expect(html).toContain("not connected to its IDE tab");
  expect(html).toContain('"transient":true');
  expect(clients.size).toBe(1);
});

test("an attachment whose tab is gone is dropped, its requests fail, and the next tab's port takes over", async () => {
  const { worker, clients, relays, attach } = setup({ relays: 2, attachWaitMs: 500 });
  const first = attach(relays[0]);
  const hanging = worker.fetch(request("/slow"), "page")!;
  await first.next("open");
  clients.delete(relays[0]!.id);
  await Bun.sleep(300);
  const next = worker.fetch(request("/next"), "page")!;
  expect((await hanging).status).toBe(502);
  await Bun.sleep(20);
  expect(relays[1]!.messages).toEqual([{ type: SW_NEED_PORT }]);
  const second = attach(relays[1]);
  const open = await second.next("open");
  respond(second, open.id, [], ["from the new owner"]);
  expect(await (await next).text()).toBe("from the new owner");
  first.port.close();
  second.port.close();
});

test("a port whose listener was replaced on its way is never used, whichever port arrives first", async () => {
  // A dev server that restarts as it starts sends two ports within a millisecond.
  for (const order of ["live-first", "stale-first"] as const) {
    const { worker, relays, attach } = setup();
    const first = attach(relays[0], order === "live-first" ? "cookies" : "detach");
    const pending = order === "stale-first" ? worker.fetch(request("/early"), "page")! : undefined;
    const second = attach(relays[0], order === "live-first" ? "detach" : "cookies");
    const [live, stale] = order === "live-first" ? [first, second] : [second, first];
    await stale.next("attached");
    const answered = pending ?? worker.fetch(request("/late"), "page")!;
    const open = await live.next("open");
    respond(live, open.id, [], [order]);
    expect(await (await answered).text()).toBe(order);
    expect(stale.requests).toEqual([{ t: "attached" }]);
    expect(worker.attachments.length).toBe(1);
    // The relay frame was not asked for another port: one was already on its way.
    expect(relays[0]!.messages).toEqual([]);
    first.port.close();
    second.port.close();
  }
});

test("a cookie write keeps its place: the IDE receives it before any later request", async () => {
  const { worker, attach } = setup();
  const ide = attach();
  const slow = worker.fetch(request("/upload", { method: "POST", body: "x".repeat(1000) }), "page")!;
  const target = new URL(COOKIE_PATH, ORIGIN);
  target.searchParams.set("line", "client=1; Path=/");
  target.searchParams.set("url", `${ORIGIN}/page`);
  const write = worker.fetch(request(target.href), "page")!;
  const later = worker.fetch(request("/api/after"), "page")!;
  const cookie = await ide.next("cookie");
  await ide.next("open", 1);
  expect(ide.requests.filter(item => item.t !== "attached").map(item => (item.t === "open" ? new URL(item.url).pathname : item.t))).toEqual(["/upload", "cookie", "/api/after"]);
  expect(cookie).toMatchObject({ line: "client=1; Path=/", url: `${ORIGIN}/page` });
  ide.reply({ t: "cookies", id: cookie.id, cookies: [{ name: "client", value: "1", path: "/", expires: null, secure: false }] });
  expect(await (await write).json()).toEqual([{ name: "client", value: "1", path: "/", expires: null, secure: false }]);
  for (const [index, pending] of [slow, later].entries()) {
    const open = await ide.next("open", index);
    respond(ide, open.id, [], []);
    expect((await pending).status).toBe(200);
  }
  ide.port.close();
});

test("cookies a response changed reach the requesting page before the response does", async () => {
  const { worker, page, attach } = setup();
  const ide = attach();
  worker.message({ data: { type: SW_SHIM }, ports: [], source: page });
  let settled = false;
  const pending = worker.fetch(request("/login", { method: "POST", body: "" }), "page")!.then(response => { settled = true; return response; });
  const open = await ide.next("open");
  const cookies = [{ name: "theme", value: "dark", path: "/", expires: null, secure: false }];
  ide.reply({ t: "output", id: open.id, output: { type: "head", status: 204, statusText: "No Content", headers: [] }, cookies });
  ide.reply({ t: "output", id: open.id, output: { type: "end" } });
  await Bun.sleep(30);
  const delivered = page.messages.find((message): message is { type: string; cookies: unknown; ack: number } => (message as { type?: unknown }).type === SW_COOKIES);
  expect(delivered?.cookies).toEqual(cookies);
  expect(settled).toBe(false);
  worker.message({ data: { type: SW_COOKIES_ACK, ack: delivered!.ack }, ports: [], source: page });
  expect((await pending).status).toBe(204);
  ide.port.close();
});

test("a page's socket port goes straight to the IDE, and only the worker's own paths skip the relay", async () => {
  const { worker, page, attach } = setup();
  const ide = attach();
  const channel = new MessageChannel();
  worker.message({ data: { type: SW_SOCKET }, ports: [channel.port2], source: page });
  await ide.next("socket");
  expect(ide.ports.length).toBe(1);
  expect(worker.fetch(request(SW_PATH), "page")).toBeUndefined();
  expect(worker.fetch(request(RELAY_PATH), "")).toBeUndefined();
  expect(worker.fetch(request("https://cdn.example/lib.js"), "page")).toBeUndefined();
  const shim = await worker.fetch(request(SHIM_PATH), "page")!;
  expect(await shim.text()).toBe("/* shim */");
  expect(shim.headers.get("content-type")).toStartWith("text/javascript");
  channel.port1.close();
  ide.port.close();
});

test("frame-ancestors is removed from every policy and nothing else", () => {
  expect(withoutFrameAncestors("default-src 'self'; frame-ancestors 'none'; img-src *")).toBe("default-src 'self'; img-src *");
  expect(withoutFrameAncestors("frame-ancestors 'self', script-src 'self'")).toBe("script-src 'self'");
  expect(withoutFrameAncestors("FRAME-ANCESTORS https://a.test")).toBe("");
  expect(withoutFrameAncestors("frame-ancestors-like x; frame-src 'self'")).toBe("frame-ancestors-like x; frame-src 'self'");
});

test("the shim goes after the doctype even when the first chunk is one byte", async () => {
  const chunks = ["<", "!doctype html", ">", "<html></html>"].map(bytes);
  const source = new ReadableStream<Uint8Array>({ pull(controller) { const next = chunks.shift(); if (next) controller.enqueue(next); else controller.close(); } });
  expect(await new Response(insertAfterDoctype(source, "<script></script>")).text()).toBe("<!doctype html><script></script><html></html>");
  const bare = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(bytes("<p>no doctype</p>")); controller.close(); } });
  expect(await new Response(insertAfterDoctype(bare, "<script></script>")).text()).toBe("<script></script><p>no doctype</p>");
});

const latin1 = (text: string) => new Uint8Array(Buffer.from(text, "latin1"));

test("a byte order mark and comments stay ahead of the doctype, and no byte of the document changes, wherever it is cut", async () => {
  const mark = "\u00ef\u00bb\u00bf";
  const doctype = "<!doctype html>";
  const script = "<script></script>";
  const license = `<!-- ${"license > text ".repeat(100)}-->`;
  // What must come before the script, and what must come after it. Every character is one byte.
  const cases = [
    [`${mark}${doctype}`, "<p>mark</p>"],
    [mark, "<p>mark, no doctype</p>"],
    [`<!-- a > b, \u00e9\u00ff -->\n<!-- c --!>\n${doctype}`, "<p>comments</p>"],
    [`${mark}\n<!--><!--->${license}${doctype}`, "<p>empty and long comments</p>"],
    [`<?xml version="1.0"?>\n<!DOCTYPE html PUBLIC "x">`, "<p>declaration</p>"],
    ["<!-- a comment, no doctype -->", "<p>text</p>"],
    ["<!--!> --><!---!> -->", "<!p>not comment ends</p>"],
    // Three bytes that a lowercased byte order mark equals are content.
    ["", `\u00cf\u00bb\u00bf${doctype}`],
    ["", "<!do"],
  ] as const;
  const insert = async (chunks: readonly string[]) => {
    const source = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(latin1(chunk));
        controller.close();
      },
    });
    return Buffer.from(await new Response(insertAfterDoctype(source, script)).arrayBuffer()).toString("latin1");
  };
  for (const [before, after] of cases) {
    const document = before + after;
    const expected = `${before}${script}${after}`;
    expect(await insert([document])).toBe(expected);
    expect(await insert(Array.from(document))).toBe(expected);
    for (let cut = 0; cut <= document.length; cut++) expect(await insert([document.slice(0, cut), document.slice(cut)])).toBe(expected);
  }
  // A page that ends inside a comment or its doctype has no place where a script would run.
  for (const document of ["<!-- never closed <!doctype html>", "<!doctype html"]) expect(await insert([document])).toBe(document);
});

/** Counts the bytes and characters that `run` hands to the functions that search or decode a whole range. */
async function searched(run: () => Promise<unknown>): Promise<number> {
  const originals = { exec: RegExp.prototype.exec, decode: TextDecoder.prototype.decode, indexOf: Uint8Array.prototype.indexOf };
  let count = 0;
  RegExp.prototype.exec = function (text) { count += text.length; return originals.exec.call(this, text); };
  TextDecoder.prototype.decode = function (input, options) { count += input?.byteLength ?? 0; return originals.decode.call(this, input, options); };
  Uint8Array.prototype.indexOf = function (wanted, from = 0) {
    const found = originals.indexOf.call(this, wanted, from);
    count += (found < 0 ? this.length : found + 1) - from;
    return found;
  };
  try { await run(); } finally {
    RegExp.prototype.exec = originals.exec;
    TextDecoder.prototype.decode = originals.decode;
    Uint8Array.prototype.indexOf = originals.indexOf;
  }
  return count;
}

test("a page that goes on with comments arrives as it is sent, costs work in line with its length, and can be cancelled", async () => {
  const comment = "<!-- a > waiting -->\n";
  for (const [opening, repeated] of [["<!--", " a > never closed -"], ["", comment]] as const) {
    const chunk = latin1(repeated);
    const length = 2_000;
    let sent = 0;
    let cancelled: unknown;
    // The source stays open until the reader cancels it. The limit only keeps a reader that waits for its end from hanging.
    const source = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent > 2 * length) { controller.close(); return; }
        controller.enqueue(sent++ === 0 ? latin1(opening + repeated) : chunk);
      },
      cancel(reason) { cancelled = reason; },
    });
    const reader = insertAfterDoctype(source, "<script></script>").getReader();
    let received = 0;
    let behind = 0;
    const work = await searched(async () => {
      while (received < length * chunk.length) {
        const { value, done } = await reader.read();
        if (done) break;
        received += value.length;
        behind = Math.max(behind, sent * chunk.length + opening.length - received);
      }
    });
    // A few chunks wait in the streams' own queues, and no more are asked for than the reader takes.
    expect(behind).toBeLessThan(8 * chunk.length);
    expect(work).toBeLessThan(3 * received);
    await reader.cancel("closed");
    expect(cancelled).toBe("closed");
  }
});

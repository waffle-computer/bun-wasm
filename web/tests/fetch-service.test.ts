import { afterEach, expect, test } from "bun:test";
import { serveFetches, type FetchServiceOptions } from "../src/net/fetch-service.js";
import { fakeLocalListener } from "./local-listener-fake.js";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const clean of cleanups.splice(0)) clean();
});

function start(options: FetchServiceOptions) {
  const listener = fakeLocalListener();
  const stop = serveFetches(listener.port, options);
  cleanups.push(stop, listener.dispose);
  return listener;
}

interface Seen { url: string; init: RequestInit }

/** A service whose page has `respond` as its `fetch`. */
function startWith(respond: (seen: Seen) => Response | Promise<Response>, options: FetchServiceOptions = {}) {
  const calls: Seen[] = [];
  const fetch = async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return respond({ url, init });
  };
  return { ...start({ ...options, fetch }), calls };
}

function text(bytes: Uint8Array): string {
  return Array.from(bytes, byte => String.fromCharCode(byte)).join("");
}

/** The parts of an answer, with its body still in chunks. */
function parse(bytes: Uint8Array) {
  const whole = text(bytes);
  const end = whole.indexOf("\r\n\r\n");
  const [first = "", ...lines] = whole.slice(0, end).split("\r\n");
  const headers = new Map(lines.map(line => [line.slice(0, line.indexOf(":")), line.slice(line.indexOf(":") + 2)]));
  return { first, headers, body: whole.slice(end + 4) };
}

function failureOf(bytes: Uint8Array): { name: string; message: string; code?: string } {
  const { first, headers } = parse(bytes);
  expect(first).toBe("HTTP/1.1 502 Bad Gateway");
  return JSON.parse(headers.get("x-fetch-failure") ?? "null");
}

function withUrl(response: Response, url: string, redirected = false): Response {
  return Object.defineProperties(response, { url: { value: url }, redirected: { value: redirected } });
}

test("a request goes to the page's fetch and its answer comes back in chunks", async () => {
  const { connect, calls } = startWith(() => withUrl(
    new Response("hello", { status: 201, statusText: "Made", headers: { "x-a": "caf\xe9", "content-encoding": "gzip" } }),
    "https://example.test/a?b",
  ));
  const program = connect();
  program.send("GET https://example.test/a?b HTTP/1.1\r\nHost: example.test\r\nConnection: keep-alive\r\nUser-Agent: Bun\r\nAccept-Encoding: gzip\r\nx-fetch-redirect: follow\r\nX-Own: 1\r\n\r\n");
  const { first, headers, body } = parse(await program.receiveAll());
  expect(first).toBe("HTTP/1.1 201 Made");
  expect(headers.get("x-a")).toBe("caf\xe9");
  expect(headers.get("content-encoding")).toBe("gzip");
  expect(headers.get("transfer-encoding")).toBe("chunked");
  expect(headers.has("x-fetch-url")).toBe(false);
  expect(body).toBe("5\r\nhello\r\n0\r\n\r\n");
  expect(calls).toHaveLength(1);
  expect(calls[0]?.url).toBe("https://example.test/a?b");
  expect(calls[0]?.init).toMatchObject({ method: "GET", redirect: "follow", headers: [["x-own", "1"]] });
  expect(calls[0]?.init.body).toBeUndefined();
});

test("an answer from elsewhere says from where, and a server can't speak for the service", async () => {
  const { connect } = startWith(() => withUrl(
    new Response(null, { status: 204, headers: { "x-fetch-failure": "{}", "x-fetch-url": "https://wrong.test/" } }),
    "https://example.test/end",
    true,
  ));
  const program = connect();
  program.send("GET https://example.test/ HTTP/1.1\r\n\r\n");
  const { first, headers, body } = parse(await program.receiveAll());
  expect(first).toStartWith("HTTP/1.1 204");
  expect(headers.get("x-fetch-url")).toBe("https://example.test/end");
  expect(headers.get("x-fetch-redirected")).toBe("1");
  expect(headers.has("x-fetch-failure")).toBe(false);
  expect(headers.has("transfer-encoding")).toBe(false);
  expect(body).toBe("");
});

for (const [framing, head, body] of [
  ["a length", "Content-Length: 10", "0123456789"],
  ["chunks", "Transfer-Encoding: chunked", "4\r\n0123\r\n6;x=1\r\n456789\r\n0\r\nx-trailer: 1\r\n\r\n"],
] as const) {
  test(`a body with ${framing} arrives whole, however it is cut`, async () => {
    const { connect, calls } = startWith(() => new Response());
    const program = connect();
    const request = new TextEncoder().encode(`POST http://example.test/ HTTP/1.1\r\n${head}\r\nContent-Type: text/plain\r\n\r\n${body}`);
    for (const byte of request) program.send(Uint8Array.of(byte));
    await program.receiveAll();
    const sent = calls[0]?.init.body;
    expect(sent).toBeInstanceOf(Uint8Array);
    expect(text(sent as Uint8Array)).toBe("0123456789");
    expect(calls[0]?.init.headers).toEqual([["content-type", "text/plain"]]);
  });
}

test("a large body is sent in messages of at most 64 KiB", async () => {
  const bytes = Uint8Array.from({ length: 300_000 }, (_, at) => at % 251);
  const { connect } = startWith(() => new Response(bytes));
  const program = connect();
  program.send("GET https://example.test/ HTTP/1.1\r\n\r\n");
  const pieces: Uint8Array[] = [];
  for (let piece = await program.receive(); piece.byteLength > 0; piece = await program.receive()) pieces.push(piece);
  expect(Math.max(...pieces.map(piece => piece.byteLength))).toBeLessThanOrEqual(65_536);
  // Each message behind the head is one chunk.
  const chunks = pieces.slice(1, -1).map(piece => piece.subarray(text(piece).indexOf("\r\n") + 2, -2));
  expect(Buffer.concat(chunks).equals(bytes)).toBe(true);
  expect(text(pieces.at(-1) ?? new Uint8Array())).toBe("0\r\n\r\n");
});

test("a failed fetch is told with its name, words and code", async () => {
  const { connect } = startWith(() => {
    throw Object.assign(new TypeError("Failed to fetch caf\u00e9 \u{1f980}\r\nx: y"), { code: "NOPE" });
  });
  const program = connect();
  program.send("GET https://example.test/ HTTP/1.1\r\n\r\n");
  expect(failureOf(await program.receiveAll())).toEqual({
    name: "TypeError", message: "Failed to fetch caf\u00e9 \u{1f980}\r\nx: y", code: "NOPE",
  });
});

test("a body that breaks off has no last chunk", async () => {
  const { connect, closed } = startWith(() => new Response(new ReadableStream({
    pull(controller) {
      controller.enqueue(new TextEncoder().encode("some"));
      controller.error(new Error("gone"));
    },
  }, { highWaterMark: 0 })));
  const program = connect();
  program.send("GET https://example.test/ HTTP/1.1\r\n\r\n");
  expect(parse(await program.receiveAll()).body).not.toContain("0\r\n\r\n");
  expect(closed).toEqual([1]);
});

const opaque = () => Object.defineProperty(new Response(null, { status: 200 }), "type", { value: "opaqueredirect" });

for (const [mode, code] of [["error", "UnexpectedRedirect"], ["manual", "ERR_REDIRECT_HIDDEN"]] as const) {
  test(`a redirect that the browser hides fails with "${mode}"`, async () => {
    const { connect, calls } = startWith(opaque);
    const program = connect();
    program.send(`GET https://example.test/a HTTP/1.1\r\nx-fetch-redirect: ${mode}\r\n\r\n`);
    const failure = failureOf(await program.receiveAll());
    expect(failure.code).toBe(code);
    expect(failure.message).toContain("https://example.test/a");
    expect(calls[0]?.init.redirect).toBe("manual");
  });
}

test("a program that goes away ends its fetch", async () => {
  const aborted = Promise.withResolvers<void>();
  const asked = Promise.withResolvers<void>();
  const { connect } = startWith(({ init }) => new Promise((_, reject) => {
    init.signal?.addEventListener("abort", () => {
      aborted.resolve();
      reject(new Error("aborted"));
    });
    asked.resolve();
  }));
  const program = connect();
  program.send("GET https://example.test/ HTTP/1.1\r\n\r\n");
  await asked.promise;
  program.close();
  await aborted.promise;
});

test("a program that goes away in the middle of an answer cancels its body", async () => {
  const cancelled = Promise.withResolvers<void>();
  const { connect } = startWith(() => new Response(new ReadableStream({
    pull: controller => controller.enqueue(new Uint8Array(1000)),
    cancel: () => cancelled.resolve(),
  })));
  const program = connect();
  program.send("GET https://example.test/ HTTP/1.1\r\n\r\n");
  await program.receive();
  program.close();
  await cancelled.promise;
});

const MIB = 1024 * 1024;

for (const [framing, head] of [
  ["a length", `content-length: ${257 * MIB}`],
  ["chunks", `transfer-encoding: chunked\r\n\r\n${(257 * MIB).toString(16)}`],
]) test(`a body with ${framing} that the page has no room for is refused before it comes`, async () => {
  const { connect, calls } = startWith(() => new Response());
  const program = connect();
  program.send(`POST https://example.test/ HTTP/1.1\r\n${head}\r\n\r\n`);
  const { code, message } = failureOf(await program.receiveAll());
  expect(code).toBe("ERR_FETCH_BODY_TOO_LARGE");
  expect(message).toBe("The page holds at most 256 MiB of request bodies at once");
  expect(calls).toHaveLength(0);
});

test("all requests share the room for bodies, and one that ends gives its part back", async () => {
  const { connect } = startWith(() => new Response("ok"));
  const post = (bytes: number, body = "") => {
    const program = connect();
    program.send(`POST https://example.test/ HTTP/1.1\r\ncontent-length: ${bytes}\r\n\r\n${body}`);
    return program;
  };
  const first = post(200 * MIB);
  // The second one is refused only when the service has seen the first.
  expect(failureOf(await post(100 * MIB).receiveAll()).code).toBe("ERR_FETCH_BODY_TOO_LARGE");
  expect(parse(await post(2, "hi").receiveAll()).first).toStartWith("HTTP/1.1 200");
  first.close();
  expect(failureOf(await first.receiveAll().then(() => post(300 * MIB).receiveAll())).code).toBe("ERR_FETCH_BODY_TOO_LARGE");
  const again = post(100 * MIB);
  const isRefused = await Promise.race([again.receive().then(() => true), Bun.sleep(100).then(() => false)]);
  expect(isRefused).toBe(false);
  again.close();
});

test("many programs are answered at the same time", async () => {
  const last = Promise.withResolvers<void>();
  const { connect, calls } = startWith(async ({ url }) => {
    if (calls.length === 20) last.resolve();
    await last.promise;
    return new Response(url);
  });
  const answers = Array.from({ length: 20 }, async (_, at) => {
    const program = connect();
    program.send(`GET https://example.test/${at} HTTP/1.1\r\n\r\n`);
    return parse(await program.receiveAll()).body;
  });
  const bodies = await Promise.all(answers);
  expect(bodies.every((body, at) => body.includes(`https://example.test/${at}\r\n`))).toBe(true);
});

for (const [what, request] of [
  ["another protocol", "hello\r\n\r\n"],
  ["another version", "GET https://example.test/ HTTP/1.0\r\n\r\n"],
  ["a path instead of a URL", "GET /a HTTP/1.1\r\n\r\n"],
  ["a scheme that is not the web's", "GET file:///etc/passwd HTTP/1.1\r\n\r\n"],
  ["a header without a name", "GET https://example.test/ HTTP/1.1\r\n: a\r\n\r\n"],
  ["a folded header", "GET https://example.test/ HTTP/1.1\r\na: b\r\n c\r\n\r\n"],
  ["two lengths", "POST https://example.test/ HTTP/1.1\r\ncontent-length: 1\r\ncontent-length: 2\r\n\r\nab"],
  ["a length and chunks", "POST https://example.test/ HTTP/1.1\r\ncontent-length: 1\r\ntransfer-encoding: chunked\r\n\r\n0\r\n\r\n"],
  ["a wrong length", "POST https://example.test/ HTTP/1.1\r\ncontent-length: -1\r\n\r\n"],
  ["a wrong chunk", "POST https://example.test/ HTTP/1.1\r\ntransfer-encoding: chunked\r\n\r\nzz\r\n"],
  ["an unknown redirect mode", "GET https://example.test/ HTTP/1.1\r\nx-fetch-redirect: maybe\r\n\r\n"],
] as const) {
  test(`${what} is refused without a fetch`, async () => {
    const { connect, calls } = startWith(() => new Response());
    const program = connect();
    program.send(request);
    expect(failureOf(await program.receiveAll()).message).toStartWith("Malformed request");
    expect(calls).toHaveLength(0);
  });
}

test("packages can come from elsewhere, and other requests stay as they are", async () => {
  const asked: string[] = [];
  const { connect, calls } = startWith(() => new Response("ok"), {
    rewritePackageUrl: ({ url, kind }) => {
      asked.push(`${kind} ${url}`);
      return { url: `https://proxy.test/${kind}`, credentials: "omit" };
    },
  });
  const get = async (head: string) => {
    const program = connect();
    program.send(`GET https://registry.test/a HTTP/1.1\r\n${head}\r\n\r\n`);
    return parse(await program.receiveAll());
  };
  const metadata = "accept: application/vnd.npm.install-v1+json; q=1.0, application/json";
  await get(`x-fetch-credentials: package\r\n${metadata}`);
  await get("x-fetch-credentials: package\r\naccept: application/vnd.bun.install-tarball");
  await get(metadata);
  expect(asked).toEqual(["metadata https://registry.test/a", "tarball https://registry.test/a"]);
  expect(calls.map(call => call.url)).toEqual(["https://proxy.test/metadata", "https://proxy.test/tarball", "https://registry.test/a"]);
  expect(calls.map(call => call.init.credentials)).toEqual(["omit", "omit", undefined]);
});

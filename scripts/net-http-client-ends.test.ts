import { expect, test } from "bun:test";
import { Buffer } from "node:buffer";
import type { ClientRequest, IncomingMessage, RequestOptions } from "node:http";
import { fixture } from "./net-http-fixture";

// Every expected list below is what Bun 1.4.4 prints for tests/fixtures/net-http-client-ends.
type Failure = Error & { code?: string; cause?: unknown };
const EOF = 0;
const HEAD = "HTTP/1.1 200 OK\r\n";
const ABORTED = ["data abc", "aborted", "ECONNRESET aborted", "close"];
const describe = (error: Failure) => `${error.code ?? error.name} ${error.message}`;

function start(options: RequestOptions = {}, onResponse?: (response: IncomingMessage, request: ClientRequest) => void) {
  const state = fixture();
  const onRequest: string[] = [];
  const events: string[] = [];
  const errors: Failure[] = [];
  let response: IncomingMessage | undefined;
  const request = state.http.request({ hostname: "localhost", port: 80, agent: false, ...options }, incoming => {
    response = incoming;
    incoming.on("data", chunk => events.push(`data ${chunk}`));
    for (const event of ["end", "aborted", "close"]) incoming.on(event, () => events.push(event));
    incoming.on("error", (error: Failure) => events.push(describe(error)));
    onResponse?.(incoming, request);
  });
  request.on("error", (error: Failure) => { errors.push(error); onRequest.push(describe(error)); });
  request.on("close", () => onRequest.push("close"));
  return { state, request, onRequest, events, errors, response: () => response };
}

async function finish({ state, request }: ReturnType<typeof start>) {
  request.destroy();
  await state.pump();
  expect(state.closed).toEqual([9]);
  expect(state.pending()).toBe(0);
  expect(state.timers.size).toBe(0);
}

for (const [name, body] of [
  ["fixed", "Content-Length: 10\r\n\r\nabc"],
  ["chunked", "Transfer-Encoding: chunked\r\n\r\n3\r\nabc\r\n"],
]) {
  test(`a ${name} body cut off by the server aborts its response and closes its request`, async () => {
    const run = start();
    run.request.end();
    run.state.packets.push(Buffer.from(HEAD + body), EOF);
    await run.state.pump();
    expect(run.events).toEqual(ABORTED);
    expect(run.response()).toMatchObject({ complete: false, aborted: true });
    expect(run.onRequest).toEqual(["close"]);
    await finish(run);
  });
}

test("iterating a response that is cut off rejects, and a listener for its error is optional", async () => {
  const state = fixture();
  const pieces: string[] = [];
  const read = async (response: IncomingMessage) => {
    try { for await (const chunk of response) pieces.push(String(chunk)); }
    catch (error) { pieces.push(describe(error as Failure)); }
  };
  const packet = Buffer.from(`${HEAD}Content-Length: 10\r\n\r\nabc`);
  state.http.request({ hostname: "localhost", port: 80, agent: false }, response => { void read(response); }).end();
  state.packets.push(packet);
  await state.pump();
  state.packets.push(EOF);
  await state.pump();
  expect(pieces).toEqual(["abc", "ECONNRESET aborted"]);
  let closed = false;
  state.http.request({ hostname: "localhost", port: 80, agent: false }, response => {
    response.resume();
    response.on("close", () => { closed = true; });
  }).end();
  state.packets.push(packet, EOF);
  await state.pump();
  expect(closed).toBe(true);
});

test("a body that breaks its framing reports the error on the request and aborts the response", async () => {
  const run = start();
  run.request.end();
  run.state.packets.push(Buffer.from(`${HEAD}Transfer-Encoding: chunked\r\n\r\n3\r\nabc\r\n`), Buffer.from("zz\r\n"));
  await run.state.pump();
  expect(run.errors).toHaveLength(1);
  expect(run.errors[0]).toHaveProperty("code", "HPE_INVALID_CHUNK_SIZE");
  expect(run.onRequest.at(-1)).toBe("close");
  expect(run.events).toEqual(ABORTED);
  await finish(run);
});

test("a connection lost before the headers fails the request once", async () => {
  const run = start();
  run.request.end();
  run.state.packets.push(Buffer.from("HTTP/1.1 200"), EOF);
  await run.state.pump();
  expect(run.onRequest).toEqual(["ECONNRESET socket hang up", "close"]);
  await finish(run);
});

test("a whole response stays whole when the connection closes or the request is destroyed", async () => {
  const run = start();
  run.request.end();
  run.state.packets.push(Buffer.from(`${HEAD}Content-Length: 3\r\n\r\nabc`), EOF);
  await run.state.pump();
  expect(run.events).toEqual(["data abc", "end", "close"]);
  run.request.destroy();
  await run.state.pump();
  expect(run.onRequest).toEqual(["close"]);
  expect(run.response()).toMatchObject({ complete: true, aborted: false });
  await finish(run);
});

test("an upgraded request has its answer: later cancellation is no error", async () => {
  const controller = new AbortController();
  const run = start({ signal: controller.signal });
  let upgrades = 0;
  run.request.on("upgrade", () => { upgrades++; });
  run.request.end();
  run.state.packets.push(Buffer.from("HTTP/1.1 101 Switching Protocols\r\nConnection: upgrade\r\nUpgrade: x\r\n\r\n"));
  await run.state.pump();
  controller.abort("late");
  await run.state.pump();
  expect(upgrades).toBe(1);
  expect(run.state.closed).toEqual([]);
  await finish(run);
  expect(run.errors).toEqual([]);
});

for (const [name, error, expected] of [
  ["without an error", undefined, "ECONNRESET socket hang up"],
  ["with its own error", new Error("mine"), "Error mine"],
] as const) {
  test(`destroying a request that waits for headers ${name} reports it, then closes`, async () => {
    for (const sent of [true, false]) {
      const run = start();
      if (sent) { run.request.end(); await run.state.pump(); }
      run.request.destroy(error);
      await run.state.pump();
      expect(run.onRequest).toEqual([expected, "close"]);
      expect(run.state.pending()).toBe(0);
      expect(run.state.closed).toEqual(sent ? [9] : []);
    }
  });
}

test("destroying a request in the middle of its response aborts the response", async () => {
  const run = start({}, (response, request) => response.on("data", () => request.destroy()));
  run.request.end();
  run.state.packets.push(Buffer.from(`${HEAD}Content-Length: 10\r\n\r\nabc`));
  await run.state.pump();
  expect(run.events).toEqual(ABORTED);
  expect(run.onRequest).toEqual(["close"]);
  await finish(run);
});

test("a signal cancels a request before it is sent, while it waits and in its body", async () => {
  for (const stage of ["before", "waiting", "body"]) {
    const controller = new AbortController();
    if (stage === "before") controller.abort("stop");
    const run = start({ signal: controller.signal });
    run.request.end();
    if (stage === "body") run.state.packets.push(Buffer.from(`${HEAD}Content-Length: 10\r\n\r\nabc`));
    await run.state.pump();
    controller.abort("stop");
    await run.state.pump();
    expect(run.onRequest).toEqual(["ABORT_ERR The operation was aborted", "close"]);
    expect(run.errors[0]).toMatchObject({ name: "AbortError", cause: "stop" });
    expect(run.events).toEqual(stage === "body" ? ABORTED : []);
    expect(run.state.closed).toEqual(stage === "before" ? [] : [9]);
    expect(run.state.pending()).toBe(0);
  }
});

test("a signal is let go once the response has ended", async () => {
  const controller = new AbortController();
  const run = start({ signal: controller.signal });
  run.request.end();
  run.state.packets.push(Buffer.from(`${HEAD}Content-Length: 3\r\n\r\nabc`));
  await run.state.pump();
  controller.abort("late");
  await run.state.pump();
  expect(run.events).toEqual(["data abc", "end", "close"]);
  expect(run.errors).toEqual([]);
  await finish(run);
});

test("a signal of another type is refused", () => {
  expect(() => start({ signal: Object("stop") })).toThrow(expect.objectContaining({ code: "ERR_INVALID_ARG_TYPE" }));
});

test("credentials of the URL and of the auth option become one Authorization header", async () => {
  const cases: [string, RequestOptions, string | undefined][] = [
    ["http://localhost/", {}, undefined],
    ["http://u:p%40@localhost/", {}, "Basic dTpwQA=="],
    ["http://u:p%40@localhost/", { auth: "u:p" }, "Basic dTpw"],
    ["http://u:p%40@localhost/", { headers: { authorization: "Bearer token" } }, "Bearer token"],
  ];
  for (const [url, options, expected] of cases) {
    const state = fixture();
    const request: ClientRequest = Reflect.apply(state.http.request, state.http, [url, { agent: false, ...options }]);
    request.on("error", () => {});
    request.end();
    await state.pump();
    const wire = Buffer.concat(state.writes).toString("latin1");
    expect(Array.from(wire.matchAll(/^authorization: (.*)\r$/gim), match => match[1])).toEqual(expected ? [expected] : []);
    request.destroy();
    await state.pump();
  }
});

test("a fetch-backed request follows its signal, and its response is aborted with it", async () => {
  const waiting = new AbortController();
  const early = start({ protocol: "https:", signal: waiting.signal });
  early.request.end();
  waiting.abort("stop");
  await early.state.pump();
  expect(early.onRequest).toEqual(["ABORT_ERR The operation was aborted", "close"]);
  const controller = new AbortController();
  const run = start({ protocol: "https:", signal: controller.signal });
  run.request.end();
  run.state.packets.push(Buffer.from("abc"));
  await run.state.pump();
  controller.abort("stop");
  await run.state.pump();
  expect(run.onRequest).toEqual(["ABORT_ERR The operation was aborted", "close"]);
  expect(run.events).toEqual(ABORTED);
  expect(run.state.closed).toEqual([7]);
  expect(run.state.pending()).toBe(0);
});

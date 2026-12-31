import { expect, test } from "bun:test";
import { Buffer } from "node:buffer";
import type { ClientRequest, IncomingMessage, RequestOptions } from "node:http";
import { getEventListeners } from "node:events";
import { readFileSync } from "node:fs";
import { fixture } from "./net-http-fixture";
import { scenarios, trace } from "../tests/fixtures/fetch-client-errors/http-ends";

// Bun 1.4.4 printed these for the same scenarios over real sockets.
const printed = readFileSync(new URL("../tests/fixtures/fetch-client-errors/expected.txt", import.meta.url), "utf8").split("\n");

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

test.each(scenarios.map(scenario => [scenario.name, scenario] as const))("%s: all events come in Bun's order", async (name, scenario) => {
  const state = fixture();
  const events = await trace(scenario, {
    http: state.http, target: { hostname: "localhost", port: 80 },
    asked: () => true,
    send: text => { state.packets.push(Buffer.from(text)); },
    cut: () => { state.packets.push(EOF); },
    until: () => state.pump(),
  });
  expect(`${name}: ${events.join(" | ")}`).toBe(printed.find(line => line.startsWith(`${name}: `))!);
  expect(state.closed).toEqual(scenario.at === "before" ? [] : [9]);
  expect(state.pending()).toBe(0);
  expect(state.timers.size).toBe(0);
});

test("nobody has to listen for the error of a response, but the error of a request is thrown", async () => {
  for (const [reply, code] of [
    ["Content-Length: 10\r\n\r\nabc", undefined],
    ["Transfer-Encoding: chunked\r\n\r\n3\r\nabc\r\nzz\r\n", "HPE_INVALID_CHUNK_SIZE"],
  ]) {
    const state = fixture();
    let closed = false;
    state.http.request({ hostname: "localhost", port: 80, agent: false }, response => {
      response.resume();
      response.on("close", () => { closed = true; });
    }).end();
    state.packets.push(Buffer.from(HEAD + reply), EOF);
    const thrown = await state.pump().catch(error => error.code);
    expect(thrown).toBe(code);
    await state.pump();
    expect(closed).toBe(true);
  }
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
  expect(early.errors[0]).toMatchObject({ name: "AbortError", cause: "stop" });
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

test("a fetch-backed request without a response listener closes and lets its signal go", async () => {
  const { signal } = new AbortController();
  const state = fixture();
  const request = state.http.request({ hostname: "localhost", protocol: "https:", signal });
  let closed = false;
  request.on("close", () => { closed = true; });
  request.end();
  state.packets.push(Buffer.from("abc"), EOF);
  await state.pump();
  expect(closed).toBe(true);
  expect(getEventListeners(signal, "abort")).toEqual([]);
});

test("leaving a loop over a fetch-backed response early is no error", async () => {
  const state = fixture();
  const seen: string[] = [];
  const read = async (response: IncomingMessage) => {
    for await (const chunk of response) { seen.push(String(chunk)); break; }
  };
  const request = state.http.request({ hostname: "localhost", protocol: "https:" }, response => { void read(response); });
  for (const event of ["error", "close"]) request.on(event, () => seen.push(event));
  request.end();
  state.packets.push(Buffer.from("abc"));
  await state.pump();
  expect(seen).toEqual(["abc", "close"]);
  expect(state.closed).toEqual([7]);
});

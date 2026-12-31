import { getEventListeners, once } from "node:events";
import http from "node:http";
import net from "node:net";

/** How the program takes the response: some don't read it, and some don't even ask for it. */
type Reader = "events" | "loop" | "break" | "return" | "throw" | "nothing" | "nobody";
type Moment = "before" | "waiting" | "response" | "data" | "end" | "later";
type Act = (run: Run) => void;

export interface Scenario {
  readonly name: string;
  /** What the server sends, each piece on its own. */
  readonly reply?: readonly string[];
  /** Whether the server then ends the connection: with the last piece, or some time after it. */
  readonly cut?: "with" | "after";
  readonly reader?: Reader;
  /** An agent that keeps connections for later requests. */
  readonly keepAlive?: boolean;
  /** The request itself ends only after the reply. */
  readonly early?: boolean;
  /** The request is still open when everything has happened. */
  readonly open?: boolean;
  readonly at?: Moment;
  readonly act?: Act;
}

export interface Run {
  readonly request: http.ClientRequest;
  readonly controller: AbortController;
  response?: http.IncomingMessage;
}

/** Real sockets here, and a model of the host in `scripts/net-http-client-ends.test.ts`. */
export interface Transport {
  readonly http: { request(options: http.RequestOptions): http.ClientRequest; readonly Agent: typeof http.Agent };
  readonly target: http.RequestOptions;
  /** Whether the server has the head of the request. */
  asked(): boolean;
  send(text: string): void;
  cut(): void;
  /** Waits for that, and then lets everything happen that follows from it. */
  until(ready: () => boolean): Promise<void>;
}

type Failure = Error & { code?: string };

const HEAD = "HTTP/1.1 200 OK\r\n";
const FIXED = `${HEAD}Content-Length: 10\r\n\r\nabc`;
const CHUNKED = `${HEAD}Transfer-Encoding: chunked\r\n\r\n3\r\nabc\r\n`;
const WHOLE = `${HEAD}Content-Length: 3\r\nConnection: close\r\n\r\nabc`;
const KEPT = `${HEAD}Content-Length: 3\r\n\r\nabc`;
const UNTIL_END = `${HEAD}Connection: close\r\n\r\nabc`;
const EMPTY = `${HEAD}Content-Length: 0\r\nConnection: close\r\n\r\n`;

const abort: Act = ({ controller }) => controller.abort("stop");
const destroy: Act = ({ request }) => { request.destroy(); };
const destroyWithError: Act = ({ request }) => { request.destroy(new Error("mine")); };
const destroyResponse: Act = ({ response }) => { response?.destroy(); };
const destroyResponseWithError: Act = ({ response }) => { response?.destroy(new Error("mine")); };

const LOOPS: ReadonlySet<Reader> = new Set(["loop", "break", "return", "throw"]);
const READERS = ["events", "loop", "nothing", "nobody"] as const;
const cutOff = READERS.flatMap((reader): Scenario[] => [
  { name: `fixed, cut with the last piece, read by ${reader}`, reply: [FIXED], cut: "with", reader },
  { name: `fixed, cut later, read by ${reader}`, reply: [FIXED], cut: "after", reader },
  { name: `chunked, cut with the last piece, read by ${reader}`, reply: [CHUNKED], cut: "with", reader },
  { name: `chunked, cut later, read by ${reader}`, reply: [CHUNKED], cut: "after", reader },
  { name: `invalid in one piece, read by ${reader}`, reply: [`${CHUNKED}zz\r\n`], reader },
  { name: `invalid in two pieces, read by ${reader}`, reply: [CHUNKED, "zz\r\n"], reader },
  { name: `whole, read by ${reader}`, reply: [WHOLE], cut: "with", reader },
  { name: `whole, kept open, read by ${reader}`, reply: [KEPT], reader, open: reader === "nothing" },
  { name: `whole, on a kept connection, read by ${reader}`, reply: [KEPT], reader, keepAlive: true, open: reader === "nothing" },
  { name: `whole, on a kept connection that then closes, read by ${reader}`, reply: [KEPT], cut: "after", reader, keepAlive: true },
  { name: `until the end, read by ${reader}`, reply: [UNTIL_END], cut: "after", reader },
  { name: `empty, read by ${reader}`, reply: [EMPTY], cut: "with", reader },
]);
const acts: [string, Act][] = [
  ["abort", abort], ["destroy", destroy], ["destroy with an error", destroyWithError],
];
const responseActs: [string, Act][] = [
  ["destroy of the response", destroyResponse], ["destroy of the response with an error", destroyResponseWithError],
];
const allActs = acts.concat(responseActs);
const unanswered = acts.flatMap(([name, act]): Scenario[] => [
  { name: `${name} before it is sent`, at: "before", act },
  { name: `${name} while waiting`, at: "waiting", act },
]);
// Every way to stop reading, for a whole body and for one that is still coming.
const stopped = [false, true].flatMap(keepAlive => [
  { body: "a whole body", reply: [keepAlive ? KEPT : WHOLE], keepAlive },
  { body: "a whole body in a later packet", reply: [keepAlive ? KEPT.slice(0, -3) : WHOLE.slice(0, -3), "abc"], keepAlive },
  { body: "a partial body", reply: [FIXED], keepAlive },
]).flatMap(({ body, reply, keepAlive }): Scenario[] => {
  const where = keepAlive ? `${body} on a kept connection` : body;
  const loops = (["break", "return", "throw"] as const).map((reader): Scenario => ({ name: `${reader} in a loop over ${where}`, reply, keepAlive, reader }));
  const moments = (["response", "data", "end"] as const).filter(at => at !== "end" || body !== "a partial body");
  return loops.concat(allActs.flatMap(([name, act]): Scenario[] => moments.map((at): Scenario => ({ name: `${name} at "${at}" of ${where}`, reply, keepAlive, at, act })).concat([
    { name: `${name} after ${where}`, reply, keepAlive, at: "later", act },
    { name: `${name} after ${where} in a loop`, reply, keepAlive, at: "later", reader: "loop", act },
    { name: `${name} after ${where} that nobody read`, reply, keepAlive, at: "later", reader: "nothing", act },
    { name: `${name} after ${where} that nobody asked for`, reply, keepAlive, at: "later", reader: "nobody", act, open: responseActs.some(([other]) => other === name) },
  ])));
});

// Bun lets these errors escape from the socket, uncaught, so nothing can list them.
const UNCAUGHT = new Set(["abort", "destroy with an error"].map(name => `${name} at "data" of a whole body on a kept connection`));

export const scenarios: readonly Scenario[] = cutOff.concat([
  { name: "cut before the headers end", reply: ["HTTP/1.1 200"], cut: "with" },
  { name: "cut before anything", reply: [], cut: "after" },
  { name: "no answer yet", open: true },
  { name: "answered before the request ends", reply: [KEPT], early: true },
  { name: "answered before the request ends, on a kept connection", reply: [KEPT], early: true, keepAlive: true },
  { name: "destroy at the response, with an invalid body", reply: [`${CHUNKED}zz\r\n`], at: "response", act: destroy },
  { name: "destroy of the response at the response, with an invalid body", reply: [`${CHUNKED}zz\r\n`], at: "response", act: destroyResponse },
], unanswered, stopped.filter(({ name }) => !UNCAUGHT.has(name)));

function describe({ name, code, message }: Failure): string {
  // The parser's own words are not part of this contract.
  return code?.startsWith("HPE_") ? code : `${name} ${code} ${message}`;
}

async function readAll(response: http.IncomingMessage, reader: Reader, note: (event: string) => void): Promise<void> {
  try {
    for await (const chunk of response) {
      note(`loop ${chunk}`);
      if (reader === "break") break;
      if (reader === "return") return;
      if (reader === "throw") throw new Error("mine");
    }
    note("loop done");
  } catch (error) { note(`loop threw ${describe(error as Failure)}`); }
}

function listen(run: Run, { reader, at, act }: Scenario, note: (event: string) => void): void {
  const response = run.response!;
  for (const event of ["aborted", "close"]) response.on(event, () => note(`response ${event}`));
  if (reader && LOOPS.has(reader)) { void readAll(response, reader, note); return; }
  response.on("error", (error: Failure) => note(`response error ${describe(error)}`));
  if (reader === "nothing") return;
  response.on("data", chunk => { note(`response data ${chunk}`); if (at === "data") act?.(run); });
  response.on("end", () => { note("response end"); if (at === "end") act?.(run); });
}

/** Everything that the request and its response say, in one list. */
export async function trace(scenario: Scenario, transport: Transport): Promise<string[]> {
  const { reply = [], cut, reader, keepAlive, early, open, at, act } = scenario;
  const events: string[] = [];
  const note = (event: string) => { events.push(event); };
  const controller = new AbortController();
  const agent = keepAlive ? new transport.http.Agent({ keepAlive }) : undefined;
  const request = transport.http.request({ ...transport.target, method: early ? "POST" : "GET", agent: agent ?? false, signal: controller.signal });
  const run: Run = { request, controller };
  let closed = false;
  let sent = 0;
  const received = () => closed || (request.socket?.bytesRead ?? 0) >= sent;
  request.on("error", (error: Failure) => note(`request error ${describe(error)}`));
  request.on("close", () => { closed = true; note("request close"); });
  if (reader !== "nobody") request.on("response", response => { note("response"); run.response = response; listen(run, scenario, note); if (at === "response") act?.(run); });
  if (at === "before") act?.(run);
  if (early) request.flushHeaders();
  else request.end();
  await transport.until(() => closed || transport.asked());
  if (at === "waiting") act?.(run);
  for (const [index, piece] of reply.entries()) {
    sent += piece.length;
    transport.send(piece);
    if (cut === "with" && index === reply.length - 1) transport.cut();
    await transport.until(received);
  }
  if (early) { note("the request ends"); request.end(); }
  if (cut === "after") transport.cut();
  if (at === "later") act?.(run);
  await transport.until(() => closed || open === true);
  const { response } = run;
  if (response) note(`complete ${response.complete}, aborted ${response.aborted}`);
  note(`destroyed ${request.destroyed}, signal listeners ${getEventListeners(controller.signal, "abort").length}`);
  if (agent) note(`kept connections ${Object.values(agent.freeSockets).flat().length}`);
  request.destroy();
  await transport.until(() => closed);
  agent?.destroy();
  return events;
}

const nextTurn = () => new Promise(resolve => setTimeout(resolve, 1));
async function until(ready: () => boolean): Promise<void> {
  while (!ready()) await nextTurn();
  for (let turn = 0; turn < 5; turn++) await nextTurn();
}

async function lane(rest: Iterator<Scenario>, results: Map<string, string[]>): Promise<void> {
  let socket: net.Socket | undefined;
  let asked = false;
  const server = net.createServer(accepted => {
    socket = accepted;
    accepted.on("error", () => {});
    accepted.on("data", () => { asked = true; });
  });
  await once(server.listen(0, "127.0.0.1"), "listening");
  const { port } = server.address() as net.AddressInfo;
  const transport: Transport = {
    http, target: { host: "127.0.0.1", port }, until,
    asked: () => asked,
    send: text => { socket?.write(text); },
    cut: () => { socket?.end(); },
  };
  for (let next = rest.next(); !next.done; next = rest.next()) {
    asked = false;
    results.set(next.value.name, await trace(next.value, transport));
    socket?.destroy();
    socket = undefined;
  }
  server.close();
}

/** The scenarios over real sockets, a few at a time, each on its own connection. */
export async function overSockets(report: (name: string, events: string[]) => void): Promise<void> {
  const rest = scenarios.values();
  const results = new Map<string, string[]>();
  await Promise.all(Array.from({ length: 8 }, () => lane(rest, results)));
  for (const { name } of scenarios) report(name, results.get(name)!);
}

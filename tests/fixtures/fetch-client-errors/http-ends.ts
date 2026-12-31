import { getEventListeners, once } from "node:events";
import http from "node:http";
import net from "node:net";

/** How the program takes the response: some don't read it, and some don't even ask for it. */
type Reader = "events" | "loop" | "nothing" | "nobody";
type Moment = "before" | "waiting" | "data" | "end" | "later";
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
const cancelled = acts.flatMap(([name, act]): Scenario[] => [
  { name: `${name} before it is sent`, at: "before", act },
  { name: `${name} while waiting`, at: "waiting", act },
  { name: `${name} at the first data`, reply: [FIXED], at: "data", act },
  { name: `${name} in the body`, reply: [FIXED], at: "later", act },
  { name: `${name} in the body that nobody reads`, reply: [FIXED], at: "later", reader: "nobody", act },
  { name: `${name} in the body, in a loop`, reply: [FIXED], at: "later", reader: "loop", act },
  { name: `${name} at the end`, reply: [WHOLE], at: "end", act },
  { name: `${name} at the end, on a kept connection`, reply: [KEPT], at: "end", keepAlive: true, act },
  { name: `${name} after the end`, reply: [WHOLE], cut: "with", at: "later", act },
  { name: `${name} after a response that nobody read`, reply: [WHOLE], cut: "with", at: "later", reader: "nobody", act },
]).concat(responseActs.flatMap(([name, act]): Scenario[] => [
  { name: `${name} at the first data`, reply: [FIXED], at: "data", act },
  { name: `${name} in the body`, reply: [FIXED], at: "later", act },
  { name: `${name} after the end`, reply: [WHOLE], cut: "with", at: "later", act },
]));

export const scenarios: readonly Scenario[] = cutOff.concat([
  { name: "cut before the headers end", reply: ["HTTP/1.1 200"], cut: "with" },
  { name: "cut before anything", reply: [], cut: "after" },
  { name: "no answer yet", open: true },
  { name: "answered before the request ends", reply: [KEPT], early: true },
  { name: "answered before the request ends, on a kept connection", reply: [KEPT], early: true, keepAlive: true },
], cancelled);

function describe({ name, code, message }: Failure): string {
  // The parser's own words are not part of this contract.
  return code?.startsWith("HPE_") ? code : `${name} ${code} ${message}`;
}

async function readAll(response: http.IncomingMessage, note: (event: string) => void): Promise<void> {
  try {
    for await (const chunk of response) note(`loop ${chunk}`);
    note("loop done");
  } catch (error) { note(`loop threw ${describe(error as Failure)}`); }
}

function listen(run: Run, { reader, at, act }: Scenario, note: (event: string) => void): void {
  const response = run.response!;
  for (const event of ["aborted", "close"]) response.on(event, () => note(`response ${event}`));
  if (reader === "loop") { void readAll(response, note); return; }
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
  if (reader !== "nobody") request.on("response", response => { note("response"); run.response = response; listen(run, scenario, note); });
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

/** The scenarios over real sockets, one after the other. */
export async function overSockets(report: (name: string, events: string[]) => void): Promise<void> {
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
  for (const scenario of scenarios) {
    asked = false;
    report(scenario.name, await trace(scenario, transport));
    socket?.destroy();
    socket = undefined;
  }
  server.close();
}

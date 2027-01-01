// A DOM for tests puts its own events over the globals. The events of ports, workers and sockets stay the runtime's.
import { MessageChannel, Worker } from "node:worker_threads";

const names = ["CloseEvent", "DOMException", "ErrorEvent", "Event", "EventTarget", "MessageEvent"] as const;
const replace = `for (const name of ${JSON.stringify(names)}) globalThis[name] = class { constructor(type) { this.type = type; } };`;
const inWorker = `${replace}
const { parentPort, MessageChannel } = require("node:worker_threads");
parentPort.on("message", message => {
  const { port1, port2 } = new MessageChannel();
  port1.on("message", inner => { parentPort.postMessage([message, inner]); parentPort.close(); port1.close(); });
  port2.postMessage("through a port of its own");
});`;

async function threads(): Promise<void> {
  const worker = new Worker(inWorker, { eval: true });
  worker.on("message", message => console.log("a worker that replaced them:", message));
  worker.on("error", error => console.log("error:", error.message));
  worker.postMessage("from the parent");
  await new Promise(resolve => worker.on("exit", code => resolve(console.log("exit:", code))));
}
async function ports(): Promise<void> {
  const { port1, port2 } = new MessageChannel();
  const got = new Promise(resolve => port1.on("message", resolve));
  port2.postMessage({ map: new Map([[1, 2n]]) });
  console.log("a port:", await got);
  const closed = new Promise<void>(resolve => port2.on("close", resolve));
  port1.close();
  await closed;
  console.log("closed");
}
async function web(): Promise<void> {
  const url = URL.createObjectURL(new Blob([`self.onmessage = event => self.postMessage([event.data, "back"]);`], { type: "text/javascript" }));
  const worker = new globalThis.Worker(url);
  const got = new Promise(resolve => { worker.onmessage = event => resolve(event.data); });
  worker.postMessage("to a web worker");
  console.log("a web worker:", await got);
  worker.terminate();
}
async function socket(): Promise<void> {
  using server = Bun.serve({
    port: 0,
    fetch: (request, bun) => bun.upgrade(request) ? undefined : new Response("no"),
    websocket: { message(peer, text) { peer.send(`echo ${String(text)}`); } },
  });
  const client = new WebSocket(server.url.href.replace("http", "ws"));
  for (const act of [() => client.send("too early"), () => client.close(1005)]) console.log("refused:", refusal(act));
  const got = new Promise(resolve => { client.onmessage = event => resolve(event.data); });
  client.onopen = () => client.send("hello");
  console.log("a socket:", await got);
  const closed = new Promise<void>(resolve => { client.onclose = () => resolve(); });
  client.close();
  await closed;
}

/** The text is the engine's own. */
function refusal(act: () => void): unknown[] {
  try { act(); return []; }
  catch (error) { return [error instanceof OwnException, (error as DOMException).name, (error as DOMException).code]; }
}
/** The copy of a value, or what refuses it, by the runtime's own classes. */
function copied(value: unknown): string {
  try {
    const copy = structuredClone(value) as Error;
    return `${copy instanceof OwnException} ${copy.name}: ${copy.message}`;
  } catch (error) { return `refused by ${(error as Error).name}, ${error instanceof OwnException}`; }
}

await threads();
const OwnException = DOMException, own = [new DOMException("late", "AbortError"), new EventTarget(), () => 1];
console.log("with their stack:", structuredClone(own[0] as Error).stack === (own[0] as Error).stack);
const Replaced = class { constructor(readonly type: string) {} };
for (const name of names) Object.defineProperty(globalThis, name, { value: Replaced, configurable: true, writable: true });
console.log("copies:", own.map(copied));
await ports();
await web();
await socket();
console.log("the program keeps its own:", new Event("x") instanceof Replaced);

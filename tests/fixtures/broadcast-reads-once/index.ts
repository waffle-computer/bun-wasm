// A broadcast reads its value once, whether other threads listen or not, and everybody hears the same.
import { once } from "node:events";
import { BroadcastChannel, Worker } from "node:worker_threads";

const heard: string[] = [];
let wake = () => {};
function hear(line: string) {
  heard.push(line);
  wake();
}
async function hears(count: number) {
  while (heard.length < count) await new Promise<void>(resolve => { wake = resolve; });
  for (const line of heard.splice(0).toSorted()) console.log(" ", line);
}

const from = new BroadcastChannel("once"), near = [new BroadcastChannel("once"), new BroadcastChannel("once")];
for (const [index, channel] of near.entries()) channel.onmessage = event => hear(`near ${index}: ${JSON.stringify((event as MessageEvent).data)}`);

let count = 0;
const value = { get count() { return ++count; }, list: [1, 2] };
console.log("alone:");
from.postMessage(value);
await hears(2);

const worker = new Worker(new URL("./worker.ts", import.meta.url));
await once(worker, "message");
worker.on("message", line => hear(line));
console.log("with a worker:");
from.postMessage(value);
await hears(3);

// What can't be cloned is refused in the same way, and nobody hears of it.
for (const refused of [[1].values(), () => {}, { get text() { throw new Error("from the getter"); } }]) {
  try { from.postMessage(refused); } catch (error) { console.log((error as Error).name); }
}
console.log("from the worker:");
worker.postMessage("post");
await hears(3);
console.log("reads:", count);
await worker.terminate();
for (const channel of near.concat(from)) channel.close();

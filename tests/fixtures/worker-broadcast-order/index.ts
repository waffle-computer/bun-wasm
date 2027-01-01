import assert from "node:assert/strict";
import { once } from "node:events";
import { BroadcastChannel, MessageChannel, type MessagePort, Worker } from "node:worker_threads";

// Bun queues a thread's port messages and broadcasts together on the receiving thread, so what
// was posted first arrives first. A message may join a delivery that is already running, so only
// "M before G" can be required after earlier messages, and "G before M" on an idle port.
const ROUNDS = 200;
/**
 * Calls `done` with each group of four arrivals. A worker that is still starting may see a
 * broadcast before earlier messages, so it first answers one message with "ready".
 */
const observer = `
  const { BroadcastChannel, parentPort, workerData } = require("node:worker_threads");
  function observe(port, name, done) {
    const gate = new BroadcastChannel(name);
    let seen = "";
    const add = value => { seen += value; if (seen.length === 4) { const all = seen; seen = ""; done(all); } };
    gate.onmessage = () => add("G");
    parentPort.once("message", () => { port.on("message", add); parentPort.postMessage("ready"); });
  }
`;
function send(port: { postMessage(value: unknown): void }, gate: { postMessage(value: unknown): void }, order: string) {
  for (const step of order) (step === "G" ? gate : port).postMessage(step);
}

async function ready(worker: Worker) {
  const reply = once(worker, "message");
  worker.postMessage("start");
  assert.deepEqual(await reply, ["ready"]);
}

const child = new Worker(`${observer}
  const reply = new BroadcastChannel("to-parent");
  observe(parentPort, "to-worker", seen => {
    for (const step of "012") parentPort.postMessage(step);
    reply.postMessage("G");
    parentPort.postMessage(seen);
  });
`, { eval: true });
await ready(child);
const toWorker = new BroadcastChannel("to-worker"), fromWorker = new BroadcastChannel("to-parent");
let replies: string[] = [], finish = () => {};
const add = (value: unknown) => { replies.push(String(value)); if (replies.length === 5) finish(); };
child.on("message", add);
fromWorker.onmessage = () => add("G");
for (let round = 0; round < ROUNDS; round++) {
  replies = [];
  const complete = new Promise<void>(resolve => { finish = resolve; });
  send(child, toWorker, "012G");
  await complete;
  assert.equal(replies.find(value => value.length === 4), "012G", `round ${round}: worker`);
  assert.equal(replies.filter(value => value.length === 1).join(""), "012G", `round ${round}: parent`);
}
console.log("messages stay before a later broadcast in both directions");

const { port1, port2 } = new MessageChannel();
const sibling = new Worker(`${observer}
  observe(workerData, "sibling", seen => parentPort.postMessage(seen));
`, { eval: true, workerData: port1, transferList: [port1] });
const source = new Worker(`
  const { BroadcastChannel, parentPort, workerData } = require("node:worker_threads");
  const gate = new BroadcastChannel("sibling");
  parentPort.on("message", message => {
    if (message === "start") { parentPort.postMessage("ready"); return; }
    for (const step of "012") workerData.postMessage(step);
    gate.postMessage("G");
  });
`, { eval: true, workerData: port2, transferList: [port2] });
await ready(source);
await ready(sibling);
for (let round = 0; round < ROUNDS; round++) {
  const seen = once(sibling, "message");
  source.postMessage("go");
  assert.deepEqual(await seen, ["012G"], `round ${round}: sibling`);
}
console.log("messages between workers stay before a later broadcast");

for (let round = 0; round < 10; round++) {
  const failing = new Worker(`
    const { parentPort } = require("node:worker_threads");
    parentPort.once("message", () => {
      for (const value of [0, 1, 2]) parentPort.postMessage(value);
      throw new Error("after messages");
    });
  `, { eval: true });
  const events: unknown[] = [];
  failing.on("message", value => events.push(value));
  failing.on("error", error => events.push((error as Error).message));
  failing.postMessage("go");
  await new Promise(resolve => failing.once("exit", resolve));
  assert.deepEqual(events, [0, 1, 2, "after messages"], `round ${round}: error`);
}
console.log("messages stay before the error that follows them");

toWorker.close(); fromWorker.close();
await Promise.all([child.terminate(), sibling.terminate(), source.terminate()]);

// The receiver computes while a message "M" and then a broadcast "G" arrive, from different places.
const receiver = new Worker(`
  const { BroadcastChannel, parentPort } = require("node:worker_threads");
  const gate = new BroadcastChannel("busy");
  let seen = "";
  const add = value => { seen += value; if (seen.length === 2) { parentPort.postMessage(seen); seen = ""; } };
  gate.onmessage = () => add("G");
  parentPort.on("message", port => {
    if (port !== "busy") { port.on("message", add); parentPort.postMessage("ready"); return; }
    for (const end = performance.now() + 20; performance.now() < end;);
  });
`, { eval: true });
const other = new Worker(`
  const { BroadcastChannel, parentPort } = require("node:worker_threads");
  const gate = new BroadcastChannel("busy");
  parentPort.on("message", ({ step, port }) => {
    if (step === "post") port.postMessage("M");
    if (step === "post" || step === "broadcast") gate.postMessage("G");
    parentPort.postMessage("done");
  });
`, { eval: true });
const gate = new BroadcastChannel("busy");
async function ask(worker: Worker, message: unknown, transfer: MessagePort[] = []) {
  const reply = once(worker, "message");
  worker.postMessage(message, transfer);
  return (await reply)[0];
}
const tell = (step: string, port?: MessagePort) => ask(other, { step, port }, port ? [port] : []);
const cases: Record<string, (port: MessagePort) => unknown> = {
  "another thread broadcasts": port => { port.postMessage("M"); return tell("broadcast"); },
  "the sender closed the port": port => { port.postMessage("M"); port.close(); gate.postMessage("G"); },
  "the sender sent the port on": port => {
    port.postMessage("M");
    const moved = tell("keep", port);
    gate.postMessage("G");
    return moved;
  },
  "the port moved twice": async port => {
    const { port1, port2 } = new MessageChannel();
    const moved = once(port2, "message");
    port1.postMessage(port, [port]);
    await tell("post", (await moved)[0]);
    port1.close();
  },
};
await tell("start");
for (const [name, act] of Object.entries(cases)) {
  for (let round = 0; round < 10; round++) {
    const { port1, port2 } = new MessageChannel();
    assert.equal(await ask(receiver, port2, [port2]), "ready");
    const seen = once(receiver, "message");
    receiver.postMessage("busy");
    await act(port1);
    assert.deepEqual(await seen, ["MG"], `round ${round}: ${name}`);
  }
}
console.log("a busy worker sees a message before a later broadcast from any thread");
gate.close();
await Promise.all([receiver.terminate(), other.terminate()]);

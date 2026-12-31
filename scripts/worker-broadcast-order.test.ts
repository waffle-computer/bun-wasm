// The order between port messages and broadcasts posted by one thread, as another thread sees
// it. Bun queues both on the receiving thread, so what was posted first arrives first. Here they
// can travel separately (a lane and a pipe) and wait in separate queues, so each case forces the
// interleaving that used to swap them. `G` is the broadcast.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import type { SourcePort } from "./fixtures/shared-objects/source-runtime";
import { cleanup, closeRuntimes, group, pipeGroup, type Runtime } from "./fixtures/shared-objects/worker-group";

// The limit only catches a hang.
setDefaultTimeout(120_000);
afterEach(closeRuntimes);

const loopTurn = () => new Promise<void>(resolve => setImmediate(resolve));

interface Pair {
  sender: Runtime; receiver: Runtime; from: SourcePort; to: SourcePort;
  /** Runs `post` once in the receiver's next pump, after its lanes were read and before its pipe is. */
  beforePipeRead(post: () => void): void;
}
function observe(pair: Pair) {
  const seen: unknown[] = [];
  pair.to.on("message", value => seen.push(value));
  const gate = new pair.receiver.BroadcastChannel("order");
  const listen = Reflect.get(gate, "addEventListener");
  Reflect.apply(listen, gate, ["message", () => seen.push("G")]);
  const broadcast = new pair.sender.BroadcastChannel("order");
  cleanup.add(() => { gate.close(); broadcast.close(); });
  return { seen, broadcast: () => broadcast.postMessage("G") };
}
async function until(pair: Pair, done: () => boolean) {
  for (let turn = 0; turn < 5000 && !done(); turn++) { pair.sender.pump(); pair.receiver.pump(); await loopTurn(); }
}
/** Interrupts a channel's next read of its pipe. */
function interrupt(channel: { pump(receive: (frame: unknown) => void): boolean }) {
  return (post: () => void) => {
    const original = channel.pump;
    channel.pump = receive => { channel.pump = original; post(); return original(receive); };
  };
}

const engines = { lanes: () => { const { root, spawn } = group(); return { root, spawn: () => spawn(null, [], true) }; }, pipes: () => pipeGroup() };
function pairOf(transport: keyof typeof engines, direction: "to worker" | "to parent"): Pair {
  const { root, spawn } = engines[transport]();
  const { child, port, pipes } = spawn();
  child.pump(); root.pump();
  if (direction === "to worker") return { sender: root, receiver: child, from: port, to: child.parentPort, beforePipeRead: interrupt(pipes.child) };
  return { sender: child, receiver: root, from: child.parentPort, to: port, beforePipeRead: interrupt(pipes.parent) };
}

for (const transport of ["lanes", "pipes"] as const) {
  for (const direction of ["to worker", "to parent"] as const) {
    const name = `${transport}, ${direction}`;

    test(`${name}: a message accepted during a delivery batch stays before the broadcast`, async () => {
      const pair = pairOf(transport, direction), { seen, broadcast } = observe(pair);
      pair.from.postMessage(0); pair.from.postMessage(1);
      await until(pair, () => seen.length === 1);
      pair.from.postMessage(2); broadcast(); pair.from.postMessage(3);
      await until(pair, () => seen.length === 5);
      expect(seen).toEqual([0, 1, 2, "G", 3]);
    });

    test(`${name}: a message and a broadcast sent after the lanes were read keep their order`, async () => {
      const pair = pairOf(transport, direction), { seen, broadcast } = observe(pair);
      pair.beforePipeRead(() => { pair.from.postMessage(0); broadcast(); });
      await until(pair, () => seen.length === 2);
      expect(seen).toEqual([0, "G"]);
    });

    test(`${name}: a broadcast sent before a message stays before it`, async () => {
      const pair = pairOf(transport, direction), { seen, broadcast } = observe(pair);
      broadcast(); pair.from.postMessage(0);
      await until(pair, () => seen.length === 2);
      expect(seen).toEqual(["G", 0]);
    });
  }
}

for (const transport of ["lanes", "pipes"] as const) {
  test(`${transport}: a message to a sibling worker stays before the sender's broadcast through the root`, async () => {
    const { root, spawn } = engines[transport]();
    const first = spawn(), second = spawn();
    const { port1, port2 } = new root.MessageChannel();
    const ends: SourcePort[] = [];
    for (const [worker, end] of [[first, port1], [second, port2]] as const) {
      worker.child.parentPort.on("message", value => ends.push(value as SourcePort));
      worker.port.postMessage(end, [end]);
      for (let turn = 0, count = ends.length; turn < 50 && ends.length === count; turn++) { root.pump(); worker.child.pump(); await loopTurn(); }
    }
    root.pump();
    const [from, to] = ends;
    if (!from || !to) throw new Error("The workers did not receive their ports");
    const pair: Pair = { sender: first.child, receiver: second.child, from, to, beforePipeRead: interrupt(second.pipes.child) };
    const { seen, broadcast } = observe(pair);
    pair.beforePipeRead(() => { pair.from.postMessage(0); broadcast(); root.pump(); });
    for (let turn = 0; turn < 50 && seen.length < 2; turn++) { root.pump(); second.child.pump(); await loopTurn(); }
    expect(seen).toEqual([0, "G"]);
  });
}

test("messages and broadcasts that keep coming leave turns to other work", async () => {
  const pair = pairOf("lanes", "to worker"), { seen, broadcast } = observe(pair);
  const send = () => { pair.from.postMessage(0); broadcast(); };
  let other = -1;
  pair.to.on("message", () => {
    // Two in for each one out: the queue never empties.
    if (seen.length < 4000) { send(); send(); pair.receiver.pump(); }
    if (seen.length === 1) pair.receiver.internal.realTimers.setImmediate(() => { other = seen.filter(value => value !== "G").length; });
  });
  send();
  await until(pair, () => other >= 0);
  expect(other).toBeGreaterThan(0);
  // Bun's limit for one drain.
  expect(other).toBeLessThanOrEqual(1024);
});

test("a queue longer than one delivery limit is delivered whole and in order around other work", async () => {
  const pair = pairOf("lanes", "to worker"), { seen, broadcast } = observe(pair);
  for (let value = 0; value < 2500; value++) pair.from.postMessage(value);
  broadcast();
  await until(pair, () => seen.length === 2501);
  expect(seen.filter(value => value !== "G")).toEqual(Array.from({ length: 2500 }, (_, value) => value));
  expect(seen.indexOf("G")).toBeGreaterThanOrEqual(1024);
});

test("closing during a delivery batch that a broadcast extended delivers nothing after close", async () => {
  const pair = pairOf("lanes", "to worker"), { seen, broadcast } = observe(pair);
  pair.to.on("close", () => seen.push("close"));
  pair.from.postMessage(0); pair.from.postMessage(1);
  pair.to.on("message", value => {
    if (value === 0) { pair.from.postMessage(2); broadcast(); pair.receiver.pump(); }
    if (value === 1) { pair.to.close(); pair.from.postMessage(3); }
  });
  await until(pair, () => seen.includes("close"));
  for (let turn = 0; turn < 10; turn++) { pair.receiver.pump(); await loopTurn(); }
  expect(seen).toEqual([0, 1, 2, "G", "close"]);
});

for (const when of ["before", "after"] as const) {
  test(`a lane read that fails ${when} it ran while a broadcast is received loses neither`, async () => {
    const made = group(), { child, port, pipes } = made.spawn(null, [], true);
    child.pump(); made.root.pump();
    const pair: Pair = { sender: made.root, receiver: child, from: port, to: child.parentPort, beforePipeRead: interrupt(pipes.child) };
    const { seen, broadcast } = observe(pair);
    pair.beforePipeRead(() => { port.postMessage(0); broadcast(); made.model.control.fault = { native: "laneDrain", when }; });
    await until(pair, () => seen.length === 2);
    for (let turn = 0; turn < 5; turn++) { child.pump(); await loopTurn(); }
    expect(made.model.control.thrown.length).toBe(1);
    expect(seen.toSorted()).toEqual([0, "G"]);
  });
}

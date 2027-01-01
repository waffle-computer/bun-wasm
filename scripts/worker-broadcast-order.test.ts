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
  /** Runs `post` once in the receiver's next pump, just before it reads its pipe. */
  beforePipeRead(post: () => void): void;
  /** The same, but after its pipe was read and before its lanes are. */
  afterPipeRead(post: () => void): void;
}
function observe(pair: Pair) {
  const seen: unknown[] = [];
  pair.to.on("message", value => seen.push(value));
  hear(pair.receiver, seen);
  return { seen, broadcast: broadcastFrom(pair.sender) };
}
async function until(pair: Pair, done: () => boolean) {
  for (let turn = 0; turn < 5000 && !done(); turn++) { pair.sender.pump(); pair.receiver.pump(); await loopTurn(); }
}
type Receiving = { pump(receive: (frame: unknown) => void): boolean };
/** Interrupts a channel's next read of its pipe. */
function interrupt(channel: Receiving): Pick<Pair, "beforePipeRead" | "afterPipeRead"> {
  const once = (read: (original: () => boolean) => boolean) => {
    const original = channel.pump;
    channel.pump = receive => { channel.pump = original; return read(() => original(receive)); };
  };
  return {
    beforePipeRead: post => once(original => { post(); return original(); }),
    afterPipeRead: post => once(original => { const progress = original(); post(); return progress; }),
  };
}

const engines = { lanes: () => { const { root, spawn } = group(); return { root, spawn: () => spawn(null, [], true) }; }, pipes: () => pipeGroup() };
function pairOf(transport: keyof typeof engines, direction: "to worker" | "to parent"): Pair {
  const { root, spawn } = engines[transport]();
  const { child, port, pipes } = spawn();
  child.pump(); root.pump();
  if (direction === "to worker") return { sender: root, receiver: child, from: port, to: child.parentPort, ...interrupt(pipes.child) };
  return { sender: child, receiver: root, from: child.parentPort, to: port, ...interrupt(pipes.parent) };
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

    for (const when of ["beforePipeRead", "afterPipeRead"] as const) {
      test(`${name}: a message and a broadcast sent during a pump, ${when}, keep their order`, async () => {
        const pair = pairOf(transport, direction), { seen, broadcast } = observe(pair);
        pair[when](() => { pair.from.postMessage(0); broadcast(); });
        await until(pair, () => seen.length === 2);
        expect(seen).toEqual([0, "G"]);
      });

      test(`${name}: a broadcast and a message sent during a pump, ${when}, keep their order`, async () => {
        const pair = pairOf(transport, direction), { seen, broadcast } = observe(pair);
        pair[when](() => { broadcast(); pair.from.postMessage(0); });
        await until(pair, () => seen.length === 2);
        expect(seen).toEqual(["G", 0]);
      });
    }

    test(`${name}: a broadcast sent before a message stays before it`, async () => {
      const pair = pairOf(transport, direction), { seen, broadcast } = observe(pair);
      broadcast(); pair.from.postMessage(0);
      await until(pair, () => seen.length === 2);
      expect(seen).toEqual(["G", 0]);
    });
  }
}

/** Two workers with a channel between them, made by the root. */
async function siblings(transport: keyof typeof engines) {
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
  const pair: Pair = { sender: first.child, receiver: second.child, from, to, ...interrupt(second.pipes.child) };
  return { root, spawn, first, second, pair };
}
const broadcastFrom = (runtime: Runtime) => {
  const channel = new runtime.BroadcastChannel("order");
  cleanup.add(() => channel.close());
  return (value = "G") => channel.postMessage(value);
};
/** The port that the next message on `from` is. */
const arrival = (from: SourcePort) => new Promise<SourcePort>(resolve => from.once("message", value => resolve(value as SourcePort)));
const isBroadcast = (value: unknown) => typeof value === "string" && value.startsWith("G");
/** Adds every broadcast `runtime` receives to `seen`. */
function hear(runtime: Runtime, seen: unknown[]) {
  const channel = new runtime.BroadcastChannel("order");
  Reflect.apply(Reflect.get(channel, "addEventListener"), channel, ["message", (event: MessageEvent) => seen.push(event.data)]);
  cleanup.add(() => channel.close());
}

for (const transport of ["lanes", "pipes"] as const) {
  test(`${transport}: a message to a sibling worker stays before the sender's broadcast through the root`, async () => {
    const { root, second, pair } = await siblings(transport);
    const { seen, broadcast } = observe(pair);
    pair.beforePipeRead(() => { pair.from.postMessage(0); broadcast(); root.pump(); });
    for (let turn = 0; turn < 50 && seen.length < 2; turn++) { root.pump(); second.child.pump(); await loopTurn(); }
    expect(seen).toEqual([0, "G"]);
  });
}

/**
 * Runs `work` while the receiver is inside its first of two messages, so all of it is read in one
 * pump with a delivery under way. Then lets the receiver finish.
 */
async function whileBusy(pair: Pair, root: Runtime, done: () => boolean, work: () => void) {
  pair.to.once("message", () => { work(); root.pump(); pair.receiver.pump(); });
  pair.from.postMessage(0); pair.from.postMessage(1);
  await until(pair, done);
}
/** What the sender does with its port between its last message and the broadcast. */
const leavings = {
  "keeps the port": () => {},
  "closed the port": (port: SourcePort) => port.close(),
  "sent the port on": (port: SourcePort, home: SourcePort) => home.postMessage(port, [port]),
};
for (const [name, leave] of Object.entries(leavings)) {
  for (const speaker of ["sender", "root", "third worker"] as const) {
    test(`lanes: a message whose sender ${name} stays before a later broadcast from the ${speaker}`, async () => {
      const { root, first, spawn, pair } = await siblings("lanes");
      const third = spawn().child;
      third.pump(); root.pump();
      const { seen } = observe(pair), broadcast = broadcastFrom({ sender: first.child, root, "third worker": third }[speaker]);
      await whileBusy(pair, root, () => seen.length === 4, () => {
        pair.from.postMessage(2); leave(pair.from, first.child.parentPort); broadcast();
      });
      expect(seen).toEqual([0, 1, 2, "G"]);
    });
  }
}

test("lanes: a message posted because of another thread's broadcast stays after it", async () => {
  const { root, first, pair } = await siblings("lanes");
  const { seen } = observe(pair), broadcast = broadcastFrom(root);
  const answer = new first.child.BroadcastChannel("order");
  const answered = new Promise<void>(resolve => Reflect.set(answer, "onmessage", () => { pair.from.postMessage(0); resolve(); }));
  cleanup.add(() => answer.close());
  broadcast();
  first.child.pump(); await answered;
  await until({ ...pair, sender: root }, () => seen.length === 2);
  expect(seen).toEqual(["G", 0]);
});

test("lanes: the end of a sender's thread does not move its last message before an earlier broadcast", async () => {
  const { root, first, pair } = await siblings("lanes");
  const { seen, broadcast } = observe(pair);
  broadcast(); pair.from.postMessage(0);
  // The parent reports the exit on this path. The root then tells the receiver to close the port.
  first.pipes.child.send({ kind: "up", body: { kind: "gone", path: [0] } });
  await until({ ...pair, sender: root }, () => seen.length === 2);
  expect(seen).toEqual(["G", 0]);
});

test("lanes: messages from two workers stay before every broadcast a third thread sends after them", async () => {
  const { root, first, second, pair } = await siblings("lanes");
  const seen: unknown[] = [];
  pair.to.on("message", value => seen.push(value));
  second.child.parentPort.on("message", value => seen.push(value));
  hear(second.child, seen);
  const says = [root, first.child].map(broadcastFrom);
  const sent: unknown[] = [];
  const post = (port: SourcePort, value: string) => { port.postMessage(value); sent.push(value); };
  await whileBusy(pair, root, () => seen.length === 14, () => {
    for (let round = 0; round < 3; round++) {
      post(pair.from, `first ${round}`); says[0]?.(`G root ${round}`); sent.push(`G root ${round}`);
      post(second.port, `root ${round}`); says[1]?.(`G first ${round}`); sent.push(`G first ${round}`);
      root.pump();
    }
  });
  for (const broadcast of sent.filter(isBroadcast)) {
    const earlier = sent.slice(0, sent.indexOf(broadcast)).filter(value => !isBroadcast(value));
    expect(seen.slice(0, seen.indexOf(broadcast))).toEqual(expect.arrayContaining(earlier));
  }
});

test("lanes: messages from a port that moved twice stay before each owner's broadcast", async () => {
  const { root, first, second, spawn, pair } = await siblings("lanes");
  const third = spawn();
  third.child.pump(); root.pump();
  const seen: unknown[] = [];
  pair.to.on("message", value => seen.push(value));
  hear(second.child, seen);
  const [firstSays, rootSays, thirdSays] = [first.child, root, third.child].map(broadcastFrom);
  // The port goes from the first worker to the root and on to the third worker, all before the
  // receiver reads anything.
  const atRoot = arrival(first.port);
  const atThird = arrival(third.child.parentPort);
  pair.from.postMessage(0); firstSays?.("G first");
  pair.from.postMessage(1); first.child.parentPort.postMessage(pair.from, [pair.from]);
  root.pump();
  const movedOnce = await atRoot;
  movedOnce.postMessage(2); rootSays?.("G root");
  movedOnce.postMessage(3); third.port.postMessage(movedOnce, [movedOnce]);
  third.child.pump();
  const movedTwice = await atThird;
  movedTwice.postMessage(4); thirdSays?.("G third");
  root.pump();
  await until({ ...pair, sender: root }, () => seen.length === 8);
  expect(seen.filter(value => typeof value === "number")).toEqual([0, 1, 2, 3, 4]);
  expect(seen.filter(isBroadcast)).toEqual(["G first", "G root", "G third"]);
  expect(seen.indexOf(0)).toBeLessThan(seen.indexOf("G first"));
  expect(seen.indexOf(2)).toBeLessThan(seen.indexOf("G root"));
  expect(seen.indexOf(4)).toBeLessThan(seen.indexOf("G third"));
});

test("lanes: a message does not wait for a broadcast that cannot arrive", async () => {
  const { root, spawn } = group(), sender = spawn(), channel = new sender.child.BroadcastChannel("order");
  cleanup.add(() => channel.close());
  sender.child.pump(); root.pump();
  // The broadcast stays in the sender's pipe: the root is not running.
  const receiver = spawn(null, [], true);
  receiver.child.pump(); root.pump();
  const { port1, port2 } = new root.MessageChannel();
  const [from, to] = [arrival(sender.child.parentPort), arrival(receiver.child.parentPort)];
  sender.port.postMessage(port1, [port1]); receiver.port.postMessage(port2, [port2]);
  sender.child.pump(); receiver.child.pump();
  const seen: unknown[] = [];
  (await to).on("message", value => seen.push(value));
  channel.postMessage("G"); (await from).postMessage(0);
  // The message it holds keeps the loop turning, even when nothing else would.
  expect(receiver.child.step()).toBe("progress");
  for (let turn = 0; turn < 5; turn++) { receiver.child.pump(); await loopTurn(); }
  expect(seen).toEqual([0]);
});

// A thread that waits with Atomics.wait and then receives once does not pump again.
test("lanes: a new worker's first synchronous receive finds a message posted after an old broadcast", () => {
  const { root, spawn } = group();
  spawn();
  broadcastFrom(root)();
  const { child, port } = spawn();
  port.postMessage("first");
  expect(child.receiveMessageOnPort(child.parentPort)).toEqual({ message: "first" });
});

test("lanes: synchronous calls between workers that broadcast a log each get their own reply", async () => {
  const { first, second, pair } = await siblings("lanes");
  const log = broadcastFrom(second.child), replies: unknown[] = [];
  for (const call of [0, 1, 2]) {
    pair.from.postMessage(call);
    const message = second.child.receiveMessageOnPort(pair.to)?.message;
    log(); pair.to.postMessage(message);
    replies.push(first.child.receiveMessageOnPort(pair.from)?.message);
  }
  expect(replies).toEqual([0, 1, 2]);
});

test("lanes: a synchronous receive takes one message and leaves the next behind its broadcast", async () => {
  const { root, second, pair } = await siblings("lanes");
  const { seen, broadcast } = observe(pair);
  broadcast(); pair.from.postMessage(0); pair.from.postMessage(1);
  expect(second.child.receiveMessageOnPort(pair.to)).toEqual({ message: 0 });
  // The delivery that was due for 0 runs out first: 1 may join it, as in Bun.
  await loopTurn();
  root.pump();
  await until({ ...pair, sender: root }, () => seen.length === 2);
  expect(seen).toEqual(["G", 1]);
});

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
    const pair: Pair = { sender: made.root, receiver: child, from: port, to: child.parentPort, ...interrupt(pipes.child) };
    const { seen, broadcast } = observe(pair);
    port.postMessage(0); broadcast();
    made.model.control.fault = { native: "laneDrain", when };
    expect(() => child.pump()).toThrow("core data allocation failed");
    await until(pair, () => seen.length === 2);
    for (let turn = 0; turn < 5; turn++) { child.pump(); await loopTurn(); }
    expect(made.model.control.thrown.length).toBe(1);
    expect(seen.toSorted()).toEqual([0, "G"]);
  });
}

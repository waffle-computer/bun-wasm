// The order between port messages and broadcasts posted by one thread, as another thread sees
// it. Bun queues both on the receiving thread, so what was posted first arrives first. Here they
// wait in separate queues, so each case forces the interleaving that used to swap them. `G` is
// the broadcast.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { workerGroup } from "./fixtures/shared-objects/programs";
import type { Channel } from "./fixtures/shared-objects/runtime-types";
import type { SourcePort } from "./fixtures/shared-objects/source-runtime";

// The limit only catches a hang.
setDefaultTimeout(120_000);
const cleanup = new Set<() => void>();
afterEach(() => { for (const close of Array.from(cleanup).toReversed()) close(); cleanup.clear(); });

type Group = ReturnType<typeof workerGroup>;
type Worker = ReturnType<Group["start"]>;
type Runtime = Group["parent"];
/** Bun's `drainBatchLimit`. */
const DELIVERY_LIMIT = 1024;
const loopTurn = () => new Promise<void>(resolve => setImmediate(resolve));

interface Pair {
  readonly root: Runtime; readonly sender: Runtime; readonly receiver: Runtime;
  readonly from: SourcePort; readonly to: SourcePort;
  /** Where the receiver reads. */
  readonly input: Channel;
}
function observe(pair: Pair) {
  const seen: unknown[] = [];
  pair.to.on("message", value => seen.push(value));
  hear(pair.receiver, seen);
  return { seen, broadcast: broadcastFrom(pair.sender) };
}
async function until(pair: Pair, done: () => boolean) {
  for (let turn = 0; turn < 5000 && !done(); turn++) { pair.sender.pump(); pair.root.pump(); pair.receiver.pump(); await loopTurn(); }
}
/** Runs `post` once in the receiver's next pump, just before or after it reads its pipe. */
const interruptions = {
  "before the read"({ input }: Pair, post: () => void) {
    const { pump } = input;
    input.pump = receive => { input.pump = pump; post(); return pump(receive); };
  },
  "after the read"({ input }: Pair, post: () => void) {
    const { pump } = input;
    input.pump = receive => { input.pump = pump; const progress = pump(receive); post(); return progress; };
  },
};
const broadcastFrom = (runtime: Runtime) => {
  const channel = new runtime.BroadcastChannel("order");
  cleanup.add(() => channel.close());
  return (value = "G") => channel.postMessage(value);
};
/** Adds every broadcast `runtime` receives to `seen`. */
function hear(runtime: Runtime, seen: unknown[]) {
  const channel = new runtime.BroadcastChannel("order");
  channel.onmessage = event => seen.push(event.data);
  cleanup.add(() => channel.close());
}
/** The port that the next message on `from` is. */
const arrival = (from: SourcePort) => new Promise<SourcePort>(resolve => from.once("message", value => resolve(value as SourcePort)));
const isBroadcast = (value: unknown) => typeof value === "string" && value.startsWith("G");

const directions = {
  "to worker": ({ parent }: Group, { child, toChild, childChannel }: Worker): Pair => ({ root: parent, sender: parent, receiver: child, from: toChild, to: child.parentPort, input: childChannel }),
  "to parent": ({ parent }: Group, { child, toChild, parentChannel }: Worker): Pair => ({ root: parent, sender: child, receiver: parent, from: child.parentPort, to: toChild, input: parentChannel }),
};
function pairOf(direction: keyof typeof directions) {
  const group = workerGroup(cleanup), worker = group.start();
  worker.child.pump(); group.parent.pump();
  return directions[direction](group, worker);
}
/** Two workers with a channel between them, made by the root. */
async function siblings() {
  const group = workerGroup(cleanup), { parent: root } = group, first = group.start(), second = group.start();
  const { port1, port2 } = new root.MessageChannel();
  const arrivals = [arrival(first.child.parentPort), arrival(second.child.parentPort)];
  first.toChild.postMessage(port1, [port1]); second.toChild.postMessage(port2, [port2]);
  first.child.pump(); second.child.pump();
  const [from, to] = await Promise.all(arrivals);
  if (!from || !to) throw new Error("The workers did not receive their ports");
  root.pump();
  const pair: Pair = { root, sender: first.child, receiver: second.child, from, to, input: second.childChannel };
  return { root, start: () => group.start(), first, second, pair };
}

for (const direction of ["to worker", "to parent"] as const) {
  test(`${direction}: a message accepted during a delivery batch stays before the broadcast`, async () => {
    const pair = pairOf(direction), { seen, broadcast } = observe(pair);
    pair.from.postMessage(0); pair.from.postMessage(1);
    await until(pair, () => seen.length === 1);
    pair.from.postMessage(2); broadcast(); pair.from.postMessage(3);
    await until(pair, () => seen.length === 5);
    expect(seen).toEqual([0, 1, 2, "G", 3]);
  });

  for (const when of ["before the read", "after the read"] as const) {
    test(`${direction}: a message and a broadcast sent during a pump, ${when}, keep their order`, async () => {
      const pair = pairOf(direction), { seen, broadcast } = observe(pair);
      interruptions[when](pair, () => { pair.from.postMessage(0); broadcast(); });
      await until(pair, () => seen.length === 2);
      expect(seen).toEqual([0, "G"]);
    });

    test(`${direction}: a broadcast and a message sent during a pump, ${when}, keep their order`, async () => {
      const pair = pairOf(direction), { seen, broadcast } = observe(pair);
      interruptions[when](pair, () => { broadcast(); pair.from.postMessage(0); });
      await until(pair, () => seen.length === 2);
      expect(seen).toEqual(["G", 0]);
    });
  }

  test(`${direction}: a broadcast sent before a message stays before it`, async () => {
    const pair = pairOf(direction), { seen, broadcast } = observe(pair);
    broadcast(); pair.from.postMessage(0);
    await until(pair, () => seen.length === 2);
    expect(seen).toEqual(["G", 0]);
  });
}

test("a message with shared memory stays before the broadcast behind it", async () => {
  const pair = pairOf("to worker"), { seen, broadcast } = observe(pair);
  pair.from.postMessage(0); pair.from.postMessage(1);
  await until(pair, () => seen.length === 1);
  pair.from.postMessage(new SharedArrayBuffer(16)); broadcast();
  await until(pair, () => seen.length === 4);
  expect(seen.map(value => value instanceof SharedArrayBuffer ? "shared" : value)).toEqual([0, 1, "shared", "G"]);
});

test("a message to a sibling worker stays before the sender's broadcast through the root", async () => {
  const { root, pair } = await siblings();
  const { seen, broadcast } = observe(pair);
  interruptions["before the read"](pair, () => { pair.from.postMessage(0); broadcast(); root.pump(); });
  await until(pair, () => seen.length === 2);
  expect(seen).toEqual([0, "G"]);
});

/**
 * Runs `work` while the receiver is inside its first of two messages, so all of it is read in one
 * pump with a delivery under way. Then lets the receiver finish.
 */
async function whileBusy(pair: Pair, done: () => boolean, work: () => void) {
  pair.to.once("message", () => { work(); pair.root.pump(); pair.receiver.pump(); });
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
    test(`a message whose sender ${name} stays before a later broadcast from the ${speaker}`, async () => {
      const { root, first, start, pair } = await siblings();
      const third = start().child;
      third.pump(); root.pump();
      const { seen } = observe(pair), broadcast = broadcastFrom({ sender: first.child, root, "third worker": third }[speaker]);
      await whileBusy(pair, () => seen.length === 4, () => {
        pair.from.postMessage(2); leave(pair.from, first.child.parentPort); broadcast();
      });
      expect(seen).toEqual([0, 1, 2, "G"]);
    });
  }
}

test("a message posted because of another thread's broadcast stays after it", async () => {
  const { root, first, pair } = await siblings();
  const { seen } = observe(pair), broadcast = broadcastFrom(root);
  const answer = new first.child.BroadcastChannel("order");
  const answered = new Promise<void>(resolve => { answer.onmessage = () => { pair.from.postMessage(0); resolve(); }; });
  cleanup.add(() => answer.close());
  broadcast();
  first.child.pump(); await answered;
  await until(pair, () => seen.length === 2);
  expect(seen).toEqual(["G", 0]);
});

test("the end of a sender's thread does not move its last message before an earlier broadcast", async () => {
  const { first, pair } = await siblings();
  const { seen, broadcast } = observe(pair);
  broadcast(); pair.from.postMessage(0);
  // The parent reports the exit on this path. The root then tells the receiver to close the port.
  first.childChannel.send({ kind: "up", body: { kind: "gone", path: [0] } });
  await until(pair, () => seen.length === 2);
  expect(seen).toEqual(["G", 0]);
});

test("messages from two workers stay before every broadcast a third thread sends after them", async () => {
  const { root, first, second, pair } = await siblings();
  const seen: unknown[] = [];
  pair.to.on("message", value => seen.push(value));
  second.child.parentPort.on("message", value => seen.push(value));
  hear(second.child, seen);
  const says = [root, first.child].map(broadcastFrom);
  const sent: unknown[] = [];
  const post = (port: SourcePort, value: string) => { port.postMessage(value); sent.push(value); };
  await whileBusy(pair, () => seen.length === 14, () => {
    for (let round = 0; round < 3; round++) {
      post(pair.from, `first ${round}`); says[0]?.(`G root ${round}`); sent.push(`G root ${round}`);
      post(second.toChild, `root ${round}`); says[1]?.(`G first ${round}`); sent.push(`G first ${round}`);
      root.pump();
    }
  });
  for (const broadcast of sent.filter(isBroadcast)) {
    const earlier = sent.slice(0, sent.indexOf(broadcast)).filter(value => !isBroadcast(value));
    expect(seen.slice(0, seen.indexOf(broadcast))).toEqual(expect.arrayContaining(earlier));
  }
});

test("messages from a port that moved twice stay before each owner's broadcast", async () => {
  const { root, first, second, start, pair } = await siblings();
  const third = start();
  third.child.pump(); root.pump();
  const seen: unknown[] = [];
  pair.to.on("message", value => seen.push(value));
  hear(second.child, seen);
  const [firstSays, rootSays, thirdSays] = [first.child, root, third.child].map(broadcastFrom);
  // The port goes from the first worker to the root and on to the third worker, all before the
  // receiver reads anything.
  const atRoot = arrival(first.toChild);
  const atThird = arrival(third.child.parentPort);
  pair.from.postMessage(0); firstSays?.("G first");
  pair.from.postMessage(1); first.child.parentPort.postMessage(pair.from, [pair.from]);
  root.pump();
  const movedOnce = await atRoot;
  movedOnce.postMessage(2); rootSays?.("G root");
  movedOnce.postMessage(3); third.toChild.postMessage(movedOnce, [movedOnce]);
  third.child.pump();
  const movedTwice = await atThird;
  movedTwice.postMessage(4); thirdSays?.("G third");
  root.pump();
  await until(pair, () => seen.length === 8);
  expect(seen.filter(value => typeof value === "number")).toEqual([0, 1, 2, 3, 4]);
  expect(seen.filter(isBroadcast)).toEqual(["G first", "G root", "G third"]);
  expect(seen.indexOf(0)).toBeLessThan(seen.indexOf("G first"));
  expect(seen.indexOf(2)).toBeLessThan(seen.indexOf("G root"));
  expect(seen.indexOf(4)).toBeLessThan(seen.indexOf("G third"));
});

// A thread that waits with Atomics.wait and then receives once does not pump again.
test("a new worker's first synchronous receive finds a message posted after an old broadcast", () => {
  const { parent, start } = workerGroup(cleanup);
  start();
  broadcastFrom(parent)();
  const { child, toChild } = start();
  toChild.postMessage("first");
  expect(child.receiveMessageOnPort(child.parentPort)).toEqual({ message: "first" });
});

test("synchronous calls between workers that broadcast a log each get their own reply", async () => {
  const { root, first, second, pair } = await siblings();
  const log = broadcastFrom(second.child), replies: unknown[] = [];
  for (const call of [0, 1, 2]) {
    pair.from.postMessage(call); root.pump();
    const message = second.child.receiveMessageOnPort(pair.to)?.message;
    log(); pair.to.postMessage(message); root.pump();
    replies.push(first.child.receiveMessageOnPort(pair.from)?.message);
  }
  expect(replies).toEqual([0, 1, 2]);
});

test("a synchronous receive takes one message and leaves the next behind its broadcast", async () => {
  const { root, second, pair } = await siblings();
  const { seen, broadcast } = observe(pair);
  broadcast(); pair.from.postMessage(0); pair.from.postMessage(1);
  root.pump();
  expect(second.child.receiveMessageOnPort(pair.to)).toEqual({ message: 0 });
  await until(pair, () => seen.length === 2);
  expect(seen).toEqual(["G", 1]);
});

test("messages and broadcasts that keep coming leave turns to other work", async () => {
  const pair = pairOf("to worker"), { seen, broadcast } = observe(pair);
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
  expect(other).toBeLessThanOrEqual(DELIVERY_LIMIT);
});

test("a queue longer than one delivery limit is delivered whole and in order around other work", async () => {
  const pair = pairOf("to worker"), { seen, broadcast } = observe(pair);
  for (let value = 0; value < 2500; value++) pair.from.postMessage(value);
  broadcast();
  await until(pair, () => seen.length === 2501);
  expect(seen.filter(value => value !== "G")).toEqual(Array.from({ length: 2500 }, (_, value) => value));
  expect(seen.indexOf("G")).toBeGreaterThanOrEqual(DELIVERY_LIMIT);
});

test("closing during a delivery batch that a broadcast extended delivers nothing after close", async () => {
  const pair = pairOf("to worker"), { seen, broadcast } = observe(pair);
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

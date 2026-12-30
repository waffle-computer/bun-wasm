import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { Worker } from "node:worker_threads";
import { shareObjects } from "../web/src/shared-objects/page";
import { openObjectPort } from "../web/src/shared-objects/program";
import { replaceConstructor } from "../web/src/shared-objects/ready-buffers";
import { PARENT, Sent, UNANSWERED_LIMIT } from "../web/src/shared-objects/protocol";
import type { SourcePort } from "./fixtures/shared-objects/source-runtime";
import { received, type TestProgram, testKernel, tick, until, workerPair } from "./fixtures/shared-objects/programs";

// The page hands shared memory from a program to its workers and back. The page, the program's part and the
// runtime's own sources are the real ones here. The kernel and the pipes are stand-ins.

// The limit only catches a hang.
setDefaultTimeout(60_000);
const cleanup = new Set<() => void>();
afterEach(() => { for (const close of Array.from(cleanup).toReversed()) close(); cleanup.clear(); });

function buffer(first = 0) {
  const value = new SharedArrayBuffer(4);
  new Int32Array(value)[0] = first;
  return value;
}
const first = (objects: readonly unknown[] | null | undefined) => new Int32Array(objects?.[0] as SharedArrayBuffer)[0];
/** What the page has handed to a program, as its port gets it. */
function heard(port: MessagePort) {
  const messages: { from: number; objects: SharedArrayBuffer[] | null }[] = [];
  port.onmessage = ({ data }) => { if ("objects" in data) messages.push(data); };
  return messages;
}
/** What a worker holds of the buffers that it gets before the program uses them. */
function heldReady(port: MessagePort) {
  const held = new Map<number, SharedArrayBuffer>();
  port.onmessage = ({ data }) => {
    for (const number of data.ready?.forget ?? []) held.delete(number);
    for (const [number, ready] of data.ready?.buffers ?? []) held.set(number, ready);
  };
  return held;
}

test("objects reach a worker and its parent in order, and the memory is the same", async () => {
  const kernel = testKernel(cleanup), parent = kernel.start(), worker = kernel.start(parent);
  const above = openObjectPort(parent.run().port), below = openObjectPort(worker.run().port);
  const down = above.linkToWorker(worker.pid), up = below.linkToParent();
  const sent = [buffer(1), buffer(2)];
  down.send([sent[0]!]);
  down.send([sent[1]!, new WebAssembly.Memory({ initial: 1, maximum: 1, shared: true })]);
  up.send([buffer(3)]);
  expect(up.next()).toBeUndefined();
  await tick();
  const [one, two] = [up.next(), up.next()];
  expect([first(one), first(two), first(down.next())]).toEqual([1, 2, 3]);
  expect(two![1]).toBeInstanceOf(WebAssembly.Memory);
  expect(up.next()).toBeUndefined();
  new Int32Array(one![0] as SharedArrayBuffer)[0] = 11;
  expect(new Int32Array(sent[0]!)[0]).toBe(11);
});

test("nothing gets to a program of another family, to a brother or to a grandchild", async () => {
  const kernel = testKernel(cleanup);
  const parent = kernel.start(), worker = kernel.start(parent), brother = kernel.start(parent), grandchild = kernel.start(worker);
  const other = kernel.start(), otherWorker = kernel.start(other);
  const liar = worker.run();
  // This one connects before its own parent does.
  const programs = [grandchild, brother, other, otherWorker].map(process => process.run());
  const messages = programs.map(({ port }) => heard(port));
  const all = [parent, brother, other, otherWorker, grandchild];
  for (const { pid } of all) liar.say({ kind: Sent.Objects, to: pid, objects: [buffer()] });
  liar.say({ kind: Sent.Objects, to: PARENT, objects: [buffer()] });
  await tick();
  const late = kernel.start(other);
  liar.say({ kind: Sent.Objects, to: late.pid, objects: [buffer()] });
  await tick();
  const lateMessages = heard(late.run().port);
  await tick();
  expect(messages).toEqual([[{ from: PARENT, objects: [expect.any(SharedArrayBuffer)] }], [], [], []]);
  expect(lateMessages).toEqual([]);
});

test("what is no shared object and what is no message goes nowhere", async () => {
  const kernel = testKernel(cleanup), parent = kernel.start(), worker = kernel.start(parent);
  const liar = parent.run(), messages = heard(worker.run().port);
  const { pid } = worker;
  for (const nonsense of [null, {}, [], { kind: "else" }, { kind: Sent.Objects }, { kind: Sent.Counter, word: 7 }, { kind: Sent.Gone, worker: "x" },
    { kind: Sent.Counter, word: new SharedArrayBuffer(8) }, { kind: Sent.Objects, to: pid, objects: buffer() }, { kind: Sent.Objects, to: pid, objects: [new ArrayBuffer(4)] },
    { kind: Sent.Objects, to: pid, objects: [buffer(), "text"] }, { kind: Sent.Objects, to: String(pid), objects: [buffer()] }]) liar.say(nonsense);
  await tick();
  expect(messages).toEqual([]);
  liar.say({ kind: Sent.Objects, to: pid, objects: [buffer(5)] });
  await tick();
  expect(messages.map(({ objects }) => first(objects))).toEqual([5]);
});

test("objects wait for a worker that hasn't connected yet, and not for one that is given up", async () => {
  const kernel = testKernel(cleanup), parent = kernel.start(), early = kernel.start(parent), givenUp = kernel.start(parent);
  const objects = openObjectPort(parent.run().port);
  const toEarly = objects.linkToWorker(early.pid), toGivenUp = objects.linkToWorker(givenUp.pid);
  toEarly.send([buffer(1)]);
  toEarly.send([buffer(2)]);
  toGivenUp.send([buffer(3)]);
  toGivenUp.close();
  toGivenUp.close();
  await tick();
  const [earlyMessages, givenUpMessages] = [early, givenUp].map(process => heard(process.run().port));
  await tick();
  expect(earlyMessages!.map(({ objects }) => first(objects))).toEqual([1, 2]);
  expect(givenUpMessages).toEqual([]);
});

test("after an exec a process is nobody's worker, whoever of the two did it", async () => {
  const kernel = testKernel(cleanup), parent = kernel.start(), worker = kernel.start(parent);
  const parentProgram = parent.run(), link = openObjectPort(parentProgram.port).linkToWorker(worker.pid);
  worker.run().end();
  const next = worker.run(), nextMessages = heard(next.port);
  await tick();
  expect(link.next()).toBeNull();
  link.send([buffer()]);
  parentProgram.say({ kind: Sent.Objects, to: worker.pid, objects: [buffer()] });
  next.say({ kind: Sent.Objects, to: PARENT, objects: [buffer()] });
  await tick();
  expect(nextMessages).toEqual([]);
  expect(link.next()).toBeNull();

  const other = kernel.start(parent), otherMessages = heard(other.run().port);
  await tick();
  parentProgram.end();
  const second = parent.run(), secondMessages = heard(second.port);
  await tick();
  second.say({ kind: Sent.Objects, to: other.pid, objects: [buffer()] });
  await tick();
  expect(otherMessages).toEqual([]);
  // Its own new workers are workers as ever.
  const child = kernel.start(parent), childMessages = heard(child.run().port);
  second.say({ kind: Sent.Objects, to: child.pid, objects: [buffer(8)] });
  await tick();
  expect(childMessages.map(({ objects }) => first(objects))).toEqual([8]);
  expect(secondMessages).toEqual([]);
});

test("a worker ends with its program, and its own workers with it, but no other child does", async () => {
  const kernel = testKernel(cleanup), parent = kernel.start(), worker = kernel.start(parent), nested = kernel.start(worker), child = kernel.start(parent);
  const [parentProgram, workerProgram, nestedProgram, childProgram] = [parent, worker, nested, child].map(process => process.run()) as [TestProgram, TestProgram, TestProgram, TestProgram];
  for (const { port } of [workerProgram, nestedProgram]) openObjectPort(port).linkToParent();
  // Sending something to a child doesn't make it a worker.
  openObjectPort(parentProgram.port).linkToWorker(child.pid).send([buffer()]);
  await tick();
  expect([workerProgram, nestedProgram].map(program => program.wasKilled)).toEqual([false, false]);
  parentProgram.end();
  await tick();
  expect([workerProgram, nestedProgram, childProgram].map(program => program.wasKilled)).toEqual([true, true, false]);
});

test("a worker that starts after the end of its program ends at once, and another child doesn't", async () => {
  const kernel = testKernel(cleanup), parent = kernel.start(), worker = kernel.start(parent), child = kernel.start(parent);
  parent.run().end();
  const [workerProgram, childProgram] = [worker.run(), child.run()];
  openObjectPort(childProgram.port);
  await tick();
  expect(workerProgram.wasKilled).toBe(false);
  openObjectPort(workerProgram.port).linkToParent();
  await tick();
  expect([workerProgram, childProgram].map(program => program.wasKilled)).toEqual([true, false]);
});

test("the workers of a worker end in the same step, also when nobody hears of its own end", async () => {
  const kernel = testKernel(cleanup), parent = kernel.start(), worker = kernel.start(parent), nested = kernel.start(worker), child = kernel.start(worker), late = kernel.start(worker);
  const parentProgram = parent.run(), workers = [worker, nested].map(process => process.run({ endsWhenKilled: false })), childProgram = child.run();
  for (const { port } of workers) openObjectPort(port).linkToParent();
  await tick();
  parentProgram.end();
  expect(workers.map(program => program.wasKilled)).toEqual([true, true]);
  // It was made before that and connects only now.
  const lateProgram = late.run();
  openObjectPort(lateProgram.port).linkToParent();
  await tick();
  expect([lateProgram, childProgram].map(program => program.wasKilled)).toEqual([true, false]);
});

test("a worker that is killed leaves what it sent, and then the end", async () => {
  const kernel = testKernel(cleanup), parent = kernel.start(), worker = kernel.start(parent);
  const link = openObjectPort(parent.run().port).linkToWorker(worker.pid);
  const program = worker.run();
  program.say({ kind: Sent.Objects, to: PARENT, objects: [buffer(6)] });
  await tick();
  program.end();
  await tick();
  expect(first(link.next())).toBe(6);
  expect(link.next()).toBeNull();
  expect(link.next()).toBeNull();
});

test("the page keeps nothing of programs that have ended", async () => {
  const connect = shareObjects(), gone: WeakRef<object>[] = [];
  async function runFamily() {
    const life = new AbortController(), channels = [new MessageChannel(), new MessageChannel()];
    const [parent, worker] = [Symbol("parent"), Symbol("worker")];
    const programs = [{ pid: 1, process: parent, parent: Symbol("shell") }, { pid: 2, process: worker, parent }].map((identity, index) =>
      ({ ...identity, port: channels[index]!.port1, ended: life.signal, kill() {} }));
    for (const program of programs) { connect(program); gone.push(new WeakRef(program)); }
    channels[0]!.port2.postMessage({ kind: Sent.Objects, to: 77, objects: [buffer()] });
    await tick();
    life.abort();
    for (const { port2 } of channels) port2.close();
  }
  for (let index = 0; index < 20; index++) await runFamily();
  for (let round = 0; round < 10; round++) { await tick(); Bun.gc(true); }
  // The collector may take a word on the stack for one of them.
  expect(gone.filter(program => program.deref()).length).toBeLessThan(5);
});

test("a program that doesn't wait for the page is killed, and one that does may send as much as it likes", async () => {
  const kernel = testKernel(cleanup), rude = kernel.start().run();
  for (let index = 0; index <= UNANSWERED_LIMIT; index++) rude.say({ kind: "noise" });
  await tick();
  expect(rude.wasKilled).toBe(true);

  const parent = kernel.start(), polite = kernel.start(parent), count = UNANSWERED_LIMIT * 20;
  const messages = heard(parent.run().port), program = polite.run();
  const busy = new Worker(new URL("./fixtures/shared-objects/busy-worker.ts", import.meta.url), { workerData: { port: program.port, count }, transferList: [program.port as never] });
  const exited = new Promise(resolve => busy.once("exit", resolve));
  await new Promise((resolve, reject) => { busy.once("message", resolve); busy.once("error", reject); });
  // It has waited until the page had everything, so its end loses nothing.
  await busy.terminate();
  await exited;
  expect(program.wasKilled).toBe(false);
  await tick();
  expect(messages.map(({ objects }) => first(objects))).toEqual(Array.from({ length: count }, (_, index) => index));
});

test("messages with and without shared memory keep their order in both directions", async () => {
  const { child, toChild, pump } = workerPair(cleanup);
  const below = received(child.parentPort), above = received(toChild);
  const shared = buffer(1);
  const messages = ["before", { shared, view: new Int32Array(shared) }, "between", { shared, alias: shared }, "after"];
  for (const message of messages) toChild.postMessage(message);
  for (const message of messages) child.parentPort.postMessage(message);
  await until(() => below.length === 5 && above.length === 5, pump);
  const kinds = (list: unknown[]) => list.map(message => typeof message === "string" ? message : Object.keys(message as object).join());
  expect(kinds(below)).toEqual(["before", "shared,view", "between", "shared,alias", "after"]);
  expect(kinds(above)).toEqual(kinds(below));
  const [, viewed, , aliased] = below as [string, { shared: unknown; view: Int32Array }, string, { shared: unknown; alias: unknown }];
  expect(viewed.view.buffer).toBe(viewed.shared as SharedArrayBuffer);
  expect(aliased.alias).toBe(aliased.shared);
  viewed.view[0] = 21;
  expect(new Int32Array(shared)[0]).toBe(21);
});

test("a port that goes along with shared memory works, with the messages that wait in it", async () => {
  const { parent, child, toChild, pump } = workerPair(cleanup);
  const below = received(child.parentPort), shared = buffer(1);
  const { port1, port2 } = new parent.MessageChannel();
  port1.postMessage({ shared, order: 1 });
  port1.postMessage({ order: 2 });
  toChild.postMessage({ shared, port: port2 }, [port2]);
  await until(() => below.length === 1, pump);
  const { shared: sharedBelow, port } = below[0] as { shared: SharedArrayBuffer; port: typeof port1 };
  expect(child.receiveMessageOnPort(port)).toEqual({ message: { shared: expect.any(SharedArrayBuffer), order: 1 } });
  expect(child.receiveMessageOnPort(port)).toEqual({ message: { order: 2 } });
  new Int32Array(sharedBelow)[0] = 5;
  const replies = received(port1);
  port.postMessage(sharedBelow);
  await until(() => replies.length === 1, pump);
  expect(new Int32Array(replies[0] as SharedArrayBuffer)[0]).toBe(5);
});

test("a message whose sender was killed before its objects got out is an error of its port, and the next ones come", async () => {
  const { child, toChild, childProgram, pump } = workerPair(cleanup);
  const above = received(toChild), errors: unknown[] = [];
  toChild.on("messageerror", error => errors.push(error));
  child.parentPort.postMessage("before");
  child.parentPort.postMessage({ shared: buffer() });
  child.parentPort.postMessage("after");
  // The pipe has all of it. What was on its way to the page is lost with the program.
  childProgram.end();
  await until(() => above.length === 2, pump);
  expect(above).toEqual(["before", "after"]);
  expect(errors).toHaveLength(1);
});

test("workerData has shared memory before the worker's script runs, and the order of what follows is kept", async () => {
  const shared = buffer(3), { child, toChild, pump } = workerPair(cleanup, { shared, alias: shared });
  toChild.postMessage({ shared });
  toChild.postMessage("after");
  expect(child.internal.workerStartup).toBeDefined();
  expect(child.parentPort).toBeNull();
  await until(() => child.parentPort !== null, pump);
  await child.internal.workerStartup!.ready;
  const data = child.workerData as unknown as { shared: SharedArrayBuffer; alias: unknown };
  expect(data.alias).toBe(data.shared);
  new Int32Array(data.shared)[0] = 31;
  expect(new Int32Array(shared)[0]).toBe(31);
  const below = received(child.parentPort);
  await until(() => below.length === 2, pump);
  expect(below).toEqual([{ shared: expect.any(SharedArrayBuffer) }, "after"]);
});

test("a synchronous read says when the next message needs the event loop, and takes nothing away", async () => {
  const { child, toChild, pump } = workerPair(cleanup);
  // Its parent hasn't heard anything from it yet, and may never do so before it waits for an answer.
  toChild.postMessage("first");
  toChild.postMessage({ shared: buffer(4) });
  toChild.postMessage("last");
  const read = () => child.receiveMessageOnPort(child.parentPort)?.message;
  expect(read()).toBe("first");
  expect(read).toThrow(expect.objectContaining({ code: "ERR_WORKER_MESSAGE_BACKING_NOT_ATTACHED" }));
  let message: unknown;
  await until(() => { try { message = read(); return true; } catch { return false; } }, pump);
  expect(new Int32Array((message as { shared: SharedArrayBuffer }).shared)[0]).toBe(4);
  expect(read()).toBe("last");
  expect(read()).toBeUndefined();
});

test("a synchronous read takes a message whose end is still being written, as esbuild's transformSync needs", () => {
  let rest: Uint8Array[] = [];
  const { child, parent, toChild, upward, pump } = workerPair(cleanup, null, { whileWaiting: () => upward.put(rest.splice(0)) });
  pump();
  child.parentPort.postMessage("x".repeat(100_000));
  const [whole] = upward.take();
  upward.put([whole!.subarray(0, 5000)]);
  rest = [whole!.subarray(5000)];
  expect(parent.receiveMessageOnPort(toChild)).toEqual({ message: "x".repeat(100_000) });
});

test("Atomics.wait first lets a port that was just given away have what was posted to it", () => {
  const word = new Int32Array(new SharedArrayBuffer(4));
  let given: unknown;
  // The worker answers as soon as it has the question. It gets no turn but while its parent waits.
  function wait(view: Int32Array, index: number, value: number, timeout?: number) {
    child.pump();
    given ??= child.receiveMessageOnPort(child.parentPort)?.message;
    const port = given as SourcePort, question = child.receiveMessageOnPort(port)?.message as string | undefined;
    if (question) { port.postMessage(`${question}!`); Atomics.store(view, index, 1); }
    return Atomics.wait(view, index, value, timeout);
  }
  const { parent, child, toChild } = workerPair(cleanup, null, { wait: wait as typeof Atomics.wait });
  const { port1, port2 } = new parent.MessageChannel();
  toChild.postMessage(port2, [port2]);
  port1.postMessage("question");
  expect(parent.atomicsWait(word, 0, 0)).toBe("not-equal");
  expect(parent.receiveMessageOnPort(port1)).toEqual({ message: "question!" });
});

test("Atomics.wait first empties what a full pipe didn't take, and ends in time when nobody reads", () => {
  let room = 0;
  const { parent, child, toChild, downward, pump } = workerPair(cleanup, null, { whileWaiting: () => { room = Infinity; } });
  pump();
  downward.limit(() => room);
  const word = new Int32Array(new SharedArrayBuffer(4));
  toChild.postMessage("question");
  expect(child.receiveMessageOnPort(child.parentPort)).toBeUndefined();
  expect(parent.atomicsWait(word, 0, 0, 100)).toBe("timed-out");
  expect(child.receiveMessageOnPort(child.parentPort)).toEqual({ message: "question" });

  downward.limit(() => 0);
  toChild.postMessage("nobody reads this");
  expect(parent.atomicsWait(word, 0, 1)).toBe("not-equal");
  expect(parent.atomicsWait(word, 0, 0, 100)).toBe("timed-out");
  expect(parent.atomicsWait(word, 0, 0, 0)).toBe("timed-out");
  expect(() => parent.atomicsWait(new Int32Array(1) as never, 0, 0, 0)).toThrow(TypeError);
});

test("a worker that stands still gets a new signal with its task, as Angular's build needs", async () => {
  const { child, toChild, stock, pump } = workerPair(cleanup);
  const read = () => child.receiveMessageOnPort(child.parentPort)?.message as { first: Int32Array; again: Int32Array; second: Int32Array };
  pump();
  await tick();
  const [first, second] = [stock.take(4)!, stock.take(8)!].map(memory => new Int32Array(memory));
  toChild.postMessage({ first, again: first, second });
  // From here on it gets no turn of its event loop.
  const task = read();
  expect([task.first.byteLength, task.second.byteLength]).toEqual([4, 8]);
  expect(task.again.buffer).toBe(task.first.buffer);
  Atomics.store(task.first, 0, 6);
  Atomics.store(task.second, 1, 7);
  expect([first![0], second![1]]).toEqual([6, 7]);
  // It has each of them for one message. The next ones go as all others do.
  toChild.postMessage({ first });
  expect(read).toThrow(expect.objectContaining({ code: "ERR_WORKER_MESSAGE_BACKING_NOT_ATTACHED" }));
  let later: Int32Array | undefined;
  await until(() => { try { later = read().first; return true; } catch { return false; } }, pump);
  expect(later![0]).toBe(6);
});

test("the stock is filled again whenever the worker has a turn, and one buffer without a number sends all of a message the usual way", async () => {
  const { child, toChild, stock, pump } = workerPair(cleanup);
  const read = () => child.receiveMessageOnPort(child.parentPort)?.message as SharedArrayBuffer | SharedArrayBuffer[];
  pump();
  for (let round = 0; round < 40; round++) {
    await tick();
    for (let index = 0; index < 10; index++) {
      const signal = stock.take(4)!;
      new Int32Array(signal)[0] = round;
      toChild.postMessage(signal);
      expect(new Int32Array(read() as SharedArrayBuffer)[0]).toBe(round);
    }
  }
  toChild.postMessage([stock.take(4), buffer(3)]);
  expect(read).toThrow("event loop");
  let mixed: SharedArrayBuffer[] = [];
  await until(() => { try { mixed = read() as SharedArrayBuffer[]; return true; } catch { return false; } }, pump);
  expect(mixed.map(memory => new Int32Array(memory)[0])).toEqual([0, 3]);
});

test("workers hold a limited number of ready buffers, also of those that are never sent to them", async () => {
  const kernel = testKernel(cleanup), parent = kernel.start(), workers = [kernel.start(parent), kernel.start(parent)];
  const objects = openObjectPort(parent.run().port);
  expect(objects.stock.take(4)).toBeUndefined();
  // The second one connects only after everything has been sent to it.
  const held = [heldReady(workers[0]!.run().port)];
  const links = workers.map(({ pid }) => objects.linkToWorker(pid));
  for (let index = 0; index < 1000; index++) {
    const signal = objects.stock.take(4)!;
    expect(signal.byteLength).toBe(4);
    if (index % 10 === 0) await tick();
    if (index % 2 === 0) continue;
    // The first worker takes this one with the message that names it.
    const [number] = links[0]!.numbersOf(objects.copy([signal]))!;
    expect(held[0]!.delete(number!)).toBe(true);
  }
  held.push(heldReady(workers[1]!.run().port));
  await tick();
  for (const { size } of held) expect(size).toBeLessThan(300);
  expect(objects.stock.take(12)).toBeUndefined();
  for (const link of links) link.close();
  // Without a worker nothing is made in advance.
  while (objects.stock.take(4));
  expect(new SharedArrayBuffer(4).byteLength).toBe(4);
});

test("scripts get the browser's own buffers from a constructor that behaves like the browser's", async () => {
  const native = Object.getOwnPropertyDescriptor(globalThis, "SharedArrayBuffer")!, { prototype } = SharedArrayBuffer;
  const constructor = Object.getOwnPropertyDescriptor(prototype, "constructor")!;
  const ready = new SharedArrayBuffer(4), asked: number[] = [];
  try {
    replaceConstructor({ take(length) { asked.push(length); return length === 4 ? ready : undefined; } });
    expect(new SharedArrayBuffer(4)).toBe(ready);
    expect(ready).toBeInstanceOf(SharedArrayBuffer);
    expect(ready.constructor).toBe(SharedArrayBuffer);
    expect(new SharedArrayBuffer(5).byteLength).toBe(5);
    expect(asked).toEqual([4, 5]);
    const growable = new SharedArrayBuffer(4, { maxByteLength: 8 });
    expect([growable.growable, growable.maxByteLength]).toEqual([true, 8]);
    class Own extends SharedArrayBuffer {}
    expect(new Own(4)).toBeInstanceOf(Own);
    expect(new SharedArrayBuffer("4" as never).byteLength).toBe(4);
    expect(() => new SharedArrayBuffer(-1)).toThrow(RangeError);
    expect(() => Reflect.apply(SharedArrayBuffer, undefined, [4])).toThrow(TypeError);
    expect([SharedArrayBuffer.name, SharedArrayBuffer.length, SharedArrayBuffer.prototype === prototype]).toEqual(["SharedArrayBuffer", 1, true]);
    expect(asked).toEqual([4, 5, -1]);
  } finally {
    Object.defineProperty(globalThis, "SharedArrayBuffer", native);
    Object.defineProperty(prototype, "constructor", constructor);
  }
});

test("a message that names ready buffers waits until they are there, when it is faster than the page", async () => {
  const { child, toChild, stock, pump } = workerPair(cleanup);
  const signal = new Int32Array(stock.take(4)!), received: Int32Array[] = [];
  child.parentPort.on("message", message => received.push(message as Int32Array));
  toChild.postMessage(signal);
  // Its text is there, and the page has had no turn yet.
  pump();
  expect(received).toEqual([]);
  await until(() => received.length > 0, pump);
  Atomics.store(received[0]!, 0, 12);
  expect(signal[0]).toBe(12);
});

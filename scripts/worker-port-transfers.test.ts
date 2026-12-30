import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import type { SourcePort } from "./fixtures/shared-objects/source-runtime";
import { received, tick, until, workerPair } from "./fixtures/shared-objects/programs";

// What a post takes along is given away when it is sent, and not when the post throws. A port that nobody gets is closed.

// The limit only catches a hang.
setDefaultTimeout(60_000);
const cleanup = new Set<() => void>();
afterEach(() => { for (const close of Array.from(cleanup).toReversed()) close(); cleanup.clear(); });

type Pair = ReturnType<typeof workerPair>;
interface Message { readonly port: SourcePort; readonly shared: SharedArrayBuffer }
/** The ends of the channel between the two programs. Every test leaves these alone. */
const START_PORTS = 2;

function closed(port: SourcePort) {
  let isClosed = false;
  port.addEventListener("close", () => { isClosed = true; });
  return () => isClosed;
}
function errors(port: SourcePort) {
  const list: unknown[] = [];
  port.on("messageerror", error => list.push(error));
  return list;
}
/** The parent has forgotten every port but those of the start, and nothing waits for one. */
async function expectNothingLeft({ parent, pump }: Pair) {
  await until(() => parent.__fixtureOwners().length <= START_PORTS, pump);
  expect(parent.__fixtureWaiting()).toEqual([]);
}

for (const sender of ["parent", "worker"] as const) test(`a post of the ${sender} that throws sends nothing, and keeps what it had`, async () => {
  let refuses = false;
  const { parent, child, toChild, pump } = workerPair(cleanup, null, { beforeDetach() { if (refuses) throw new TypeError("The engine keeps this buffer"); } });
  const [runtime, from, to] = sender === "parent" ? [parent, toChild, child.parentPort] : [child, child.parentPort, toChild];
  const messages = received(to), refused = errors(to), shared = new SharedArrayBuffer(16);
  const { port1, port2 } = new runtime.MessageChannel(), plain = new ArrayBuffer(8);
  refuses = true;
  const post = () => from.postMessage({ shared, plain, port: port2 }, [plain, port2]);
  expect(post).toThrow("not detachable");
  refuses = false;
  expect(plain.byteLength).toBe(8);
  port2.postMessage("still here");
  expect(runtime.receiveMessageOnPort(port1)).toEqual({ message: "still here" });

  from.postMessage("before");
  post();
  from.postMessage("after");
  await until(() => messages.length === 3, pump);
  await tick();
  expect(messages.map(message => typeof message === "string" ? message : Object.keys(message as object).join())).toEqual(["before", "shared,plain,port", "after"]);
  expect(refused).toEqual([]);
  expect(plain.byteLength).toBe(0);
  const replies = received(port1);
  (messages[1] as Message).port.postMessage("reply");
  await until(() => replies.length === 1, pump);
});

test("a message that is too long for a text sends nothing either", async () => {
  const { parent, child, toChild, pump } = workerPair(cleanup);
  const messages = received(child.parentPort), { port1, port2 } = new parent.MessageChannel(), plain = new ArrayBuffer(8);
  const { stringify } = JSON;
  JSON.stringify = () => { throw new RangeError("Invalid string length"); };
  try { expect(() => toChild.postMessage({ plain, port: port2 }, [plain, port2])).toThrow(RangeError); }
  finally { JSON.stringify = stringify; }
  expect(plain.byteLength).toBe(8);
  port2.postMessage("still here");
  expect(parent.receiveMessageOnPort(port1)).toEqual({ message: "still here" });
  toChild.postMessage("next");
  await until(() => messages.length === 1, pump);
  expect(messages).toEqual(["next"]);
});

for (const outcome of ["arrives", "is lost with its sender"] as const) test(`a port that comes back with shared memory, when that ${outcome}`, async () => {
  const pair = workerPair(cleanup), { parent, child, toChild, childProgram, childChannel, pump } = pair;
  const messages = received(toChild), refused = errors(toChild), { port1, port2 } = new parent.MessageChannel();
  const isClosed = closed(port1), replies = received(port1);
  toChild.postMessage(port2, [port2]);
  child.pump();
  const lent = child.receiveMessageOnPort(child.parentPort)!.message as SourcePort;
  child.parentPort.postMessage({ port: lent, shared: new SharedArrayBuffer(8) }, [lent]);
  if (outcome === "arrives") {
    await until(() => messages.length === 1, pump);
    (messages[0] as Message).port.postMessage("reply");
    await until(() => replies.length === 1, pump);
    expect(isClosed()).toBe(false);
    return;
  }
  childProgram.end();
  await until(() => refused.length === 1, pump);
  childChannel.send({ kind: "up", body: { kind: "gone", path: [0] } });
  await until(isClosed, pump);
  port1.postMessage({ shared: new SharedArrayBuffer(8) });
  expect(messages).toEqual([]);
  expect(parent.__fixtureOwners()).toEqual([]);
  expect(parent.__fixtureWaiting()).toEqual([]);
});

for (const when of ["while it closes", "after it has closed"] as const) test(`a port that comes to a worker's port ${when} is closed`, async () => {
  const pair = workerPair(cleanup), { parent, child, toChild, pump } = pair;
  const { port1, port2 } = new parent.MessageChannel(), isClosed = closed(port1);
  toChild.postMessage({ port: port2, shared: new SharedArrayBuffer(8) }, [port2]);
  // Nobody can bind it, so all of this would wait for good.
  port1.postMessage({ shared: new SharedArrayBuffer(8) });
  child.parentPort.close();
  if (when === "after it has closed") await tick();
  await until(isClosed, pump);
  await expectNothingLeft(pair);
});

test("a port that is closed can still read the messages of the same turn, and closes the ports that it doesn't read", async () => {
  const pair = workerPair(cleanup), { port1, port2 } = new pair.parent.MessageChannel(), inner = new pair.parent.MessageChannel(), isClosed = closed(inner.port1);
  port2.postMessage("dropped by the close");
  port1.close();
  port2.postMessage("same turn");
  port2.postMessage(inner.port2, [inner.port2]);
  expect(pair.parent.receiveMessageOnPort(port1)).toEqual({ message: "same turn" });
  await until(isClosed, pair.pump);
  await expectNothingLeft(pair);
});

for (const [end, when] of [["this", "closes"], ["this", "has closed"], ["the other", "closes"], ["the other", "has closed"]] as const) test(`a post when ${end} end ${when} gives away what it takes along`, async () => {
  const pair = workerPair(cleanup), { port1, port2 } = new pair.parent.MessageChannel(), inner = new pair.parent.MessageChannel();
  const isClosed = closed(inner.port1), isOver = closed(port1), plain = new ArrayBuffer(8);
  (end === "this" ? port1 : port2).close();
  if (when === "has closed") await until(isOver, pair.pump);
  port1.postMessage({ plain, port: inner.port2 }, [plain, inner.port2]);
  expect(plain.byteLength).toBe(0);
  expect(() => port1.postMessage(() => {})).toThrow("cannot be cloned");
  await until(isClosed, pair.pump);
  await expectNothingLeft(pair);
});

test("a port that is closed by the handler of a message still gets those that were there, with ports that work", async () => {
  const pair = workerPair(cleanup), { port1, port2 } = new pair.parent.MessageChannel();
  const inner = new pair.parent.MessageChannel(), late = new pair.parent.MessageChannel(), after = new pair.parent.MessageChannel();
  const seen: unknown[] = [], replies = [inner, late].map(channel => received(channel.port1)), isAfterClosed = closed(after.port1);
  port2.on("message", message => {
    seen.push(typeof message);
    if (typeof message !== "string") { (message as SourcePort).postMessage("answer"); return; }
    if (seen.length > 1) return;
    port1.postMessage(late.port2, [late.port2]);
    port2.close();
    port1.postMessage(after.port2, [after.port2]);
  });
  port1.postMessage("first");
  port1.postMessage(inner.port2, [inner.port2]);
  port1.postMessage("last");
  await until(() => replies.every(list => list.length === 1) && isAfterClosed(), pair.pump);
  expect([seen, replies]).toEqual([["string", "object", "string", "object"], [["answer"], ["answer"]]]);
});

for (const when of ["is open", "closes"] as const) test(`the other end can go along with a post when the channel ${when}, and only this end can't`, async () => {
  const pair = workerPair(cleanup), { port1, port2 } = new pair.parent.MessageChannel(), plain = new ArrayBuffer(8), isClosed = closed(port1);
  if (when === "closes") port1.close();
  expect(() => port1.postMessage(plain, [port1, plain])).toThrow(expect.objectContaining({ name: "DataCloneError" }));
  expect(plain.byteLength).toBe(8);
  port1.postMessage(plain, [port2, plain]);
  expect(plain.byteLength).toBe(0);
  await until(isClosed, pair.pump);
  await expectNothingLeft(pair);
});

test("ports in messages that wait for a port are closed with it", async () => {
  const pair = workerPair(cleanup), { parent, child, toChild, pump } = pair;
  const outer = new parent.MessageChannel(), inner = new parent.MessageChannel(), innermost = new parent.MessageChannel();
  const all = [outer, inner, innermost].map(({ port1 }) => closed(port1));
  // One waits in the queue of the port that goes along, and the next ones for a port that nobody has yet.
  outer.port1.postMessage(innermost.port2, [innermost.port2]);
  toChild.postMessage(outer.port2, [outer.port2]);
  outer.port1.postMessage(inner.port2, [inner.port2]);
  child.parentPort.close();
  await until(() => all.every(isClosed => isClosed()), pump);
  await expectNothingLeft(pair);
});

/** The other end of `port1` came back from the worker, and a message that carries a port waits in it for one that is still under way. */
function portWithGap({ parent, child, toChild }: Pair, carried: SourcePort) {
  const { port1, port2 } = new parent.MessageChannel();
  toChild.postMessage(port2, [port2]);
  child.pump();
  const lent = child.receiveMessageOnPort(child.parentPort)!.message as SourcePort;
  parent.pump();
  child.parentPort.postMessage(lent, [lent]);
  port1.postMessage("still goes to the worker");
  parent.pump();
  const returned = parent.receiveMessageOnPort(toChild)!.message as SourcePort;
  port1.postMessage(carried, [carried]);
  expect(parent.receiveMessageOnPort(returned)).toBeUndefined();
  return { port1, returned };
}

for (const end of ["closes", "goes to nobody"] as const) test(`a port in a message that waits for an earlier one is closed when its port ${end}`, async () => {
  const pair = workerPair(cleanup), { parent, child, toChild, pump } = pair, inner = new parent.MessageChannel();
  const { port1, returned } = portWithGap(pair, inner.port2), all = [port1, inner.port1].map(closed);
  if (end === "closes") returned.close();
  else {
    child.parentPort.close();
    toChild.postMessage(returned, [returned]);
  }
  await until(() => all.every(isClosed => isClosed()), pump);
  await expectNothingLeft(pair);
});

test("a message that can't be read leaves no port behind, on either side", async () => {
  const pair = workerPair(cleanup), { parent, child, toChild, pump } = pair, { port1, port2 } = new parent.MessageChannel();
  const isClosed = closed(port1), refused = errors(child.parentPort), before = child.__fixturePorts();
  class FromAnotherEngine extends RegExp { override get flags() { return "zz"; } }
  toChild.postMessage({ port: port2, pattern: new FromAnotherEngine("a") }, [port2]);
  await until(() => refused.length === 1 && isClosed(), pump);
  expect(child.__fixturePorts()).toEqual(before);
  await expectNothingLeft(pair);
});

test("a port that has moved on isn't closed by the end of a program that had it, or by a late word about it", async () => {
  const { parent, child, toChild, childChannel, pump } = workerPair(cleanup);
  const { port1, port2 } = new parent.MessageChannel(), isClosed = closed(port1), messages = received(toChild);
  const ports = parent.__fixtureOwners().map(id => ({ id, version: 1 }));
  toChild.postMessage(port2, [port2]);
  child.pump();
  const lent = child.receiveMessageOnPort(child.parentPort)!.message as SourcePort;
  child.parentPort.postMessage(lent, [lent]);
  childChannel.send({ kind: "up", body: { kind: "gone", path: [0] } });
  await until(() => messages.length === 1, pump);
  // Version 1 is the way to the worker, and 2 the way back.
  childChannel.send({ kind: "up", body: { kind: "retire", ports: ports.slice(-1) } });
  pump();
  port1.postMessage("still connected");
  await tick();
  expect(parent.receiveMessageOnPort(messages[0] as SourcePort)).toEqual({ message: "still connected" });
  expect(isClosed()).toBe(false);
});

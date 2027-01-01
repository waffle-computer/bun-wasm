import { afterEach, expect, test } from "bun:test";
import { sourceCodec, sourcePorts, sourceV8 } from "./fixtures/shared-objects/source-runtime";
import { startupRuntime } from "./fixtures/shared-objects/startup-runtime";
import type { Channel } from "./fixtures/shared-objects/runtime-types";
import type { ObjectPort } from "../web/src/shared-objects/program";
import { ReadyStock } from "../web/src/shared-objects/ready-buffers";

const cleanup = new Set<() => void>();
afterEach(() => { for (const close of Array.from(cleanup).toReversed()) close(); cleanup.clear(); });
const tick = () => new Promise<void>(resolve => setTimeout(resolve, 5));
const copy = <T>(objects: T): T => structuredClone(objects);
type Bundle = ReturnType<ReturnType<ObjectPort["linkToParent"]>["next"]>;
/** The worker's end, where the page delivers when the test says so. */
function objectPort() {
  const arrived: Bundle[] = [];
  const port: ObjectPort = {
    copy, onNews() {}, settle() {}, stock: new ReadyStock(),
    linkToParent: () => ({ send() {}, next: () => arrived.shift(), numbersOf: () => undefined, take: () => undefined, close() {} }),
    linkToWorker() { throw new Error("This worker starts none"); },
  };
  return { port, deliver(objects: Bundle) { arrived.push(objects); port.onNews(); } };
}
function initialGraph(sender: ReturnType<typeof sourcePorts>, data: unknown, environment: unknown[] = []) {
  const parent = new sender.MessageChannel();
  cleanup.add(() => { parent.port1.close(); parent.port2.close(); });
  return sender.codec.prepare([data, environment, parent.port2], [parent.port2]);
}
function sharingSender() {
  const sender = sourcePorts({ sharedObjects: objectPort().port });
  cleanup.add(() => sender.__fixtureShutdown());
  return sender;
}
function start(graph: Parameters<typeof startupRuntime>[0]["graph"], sharedObjects?: ObjectPort, extra = {}) {
  const value = startupRuntime({ graph, sharedObjects, ...extra });
  cleanup.add(() => value.host.exit(0));
  value.host.start();
  return value;
}
const saidOnline = (frames: unknown[]) => frames.filter(frame => JSON.stringify(frame).includes('"kind":"online"'));

test("actual startup bootstrap loads the production immediate queue for scheduled callbacks", () => {
  const sender = sourcePorts();
  cleanup.add(() => sender.__fixtureShutdown());
  const initial = initialGraph(sender, null);
  initial.commit();
  const receiver = start(initial.graph);
  const seen: string[] = [];
  receiver.internal.realTimers.setImmediate(() => seen.push("queued"));
  expect(seen).toEqual([]);
  receiver.internal.runTimers();
  expect(seen).toEqual(["queued"]);
  expect(receiver.failures).toEqual([]);
});

test("only messages of ports and workerData can have shared memory", () => {
  const runtime = sharingSender(), shared = new SharedArrayBuffer(16);
  const graph = sourceCodec(copy).encode(shared), strict = sourceCodec();
  expect(() => strict.encode(shared)).toThrow("can not be cloned");
  const v8 = sourceV8(objectPort().port);
  // It leaves the process, so it is a copy, as in Bun.
  new Uint8Array(shared)[1] = 7;
  expect(v8.deserialize(v8.serialize(shared))).toEqual(new Uint8Array(16).fill(7, 1, 2).buffer);
  const bytes = Buffer.from("bun-wasm:structured\0" + JSON.stringify({ root: graph.root, nodes: graph.nodes }));
  expect(() => v8.deserialize(bytes)).toThrow("Invalid worker message");
  expect(() => runtime.internal.clonePorts?.(shared, {})).toThrow("can not be cloned");
  expect(runtime.internal.workerErrorData?.(new Error("not cloneable", { cause: shared })).code).toBe("ERR_WORKER_UNSERIALIZABLE_ERROR");
  const child = new runtime.MessageChannel(), transfer = runtime.codec.encode(child.port2, [child.port2]);
  cleanup.add(() => child.port1.close());
  runtime.__fixtureChild(linkedChannel([], []), transfer);
  const channel = new runtime.BroadcastChannel("strict");
  cleanup.add(() => channel.close());
  expect(() => channel.postMessage(shared)).toThrow("can not be cloned");
});

test("a worker's script and its preloads wait for the shared memory of workerData, and then run once", async () => {
  const sender = sharingSender(), shared = new SharedArrayBuffer(16), view = new Int32Array(shared, 4, 2);
  const ports = new sender.MessageChannel();
  cleanup.add(() => { ports.port1.close(); ports.port2.close(); });
  ports.port1.postMessage({ shared, view });
  const control = new sender.MessageChannel();
  cleanup.add(() => { control.port1.close(); control.port2.close(); });
  const data = { shared, alias: shared, view, port: ports.port2 };
  const plan = sender.codec.prepare([data, [["shared", shared]], control.port2], [ports.port2, control.port2]);
  plan.commit();
  const { port, deliver } = objectPort();
  const f = start(plan.graph, port, { execArgv: ["--conditions=vitest", "--require=preload"] });
  const { workerStartup } = f.internal, threads = f.internal.require("worker_threads");
  threads.initialize();
  expect(f.internal.workerStartup).toBe(workerStartup);
  f.internal.workerPump?.();
  await tick();
  expect([f.entries, f.preloads, f.frames]).toEqual([[], [], []]);
  expect(threads.parentPort).toBeNull();
  expect(f.host.pendingAsync).toBe(1);
  deliver(plan.graph.objects);
  expect(f.wakeups).not.toEqual([]);
  f.internal.workerPump?.();
  await workerStartup?.ready;
  await tick();
  expect(f.entries).toHaveLength(1);
  expect(f.preloads).toEqual(["preload"]);
  expect(f.process.execArgv).toEqual(["--conditions=vitest", "--require=preload"]);
  expect(f.host.pendingAsync).toBe(0);
  const value = f.entries[0] as typeof data;
  expect(value.alias).toBe(value.shared);
  expect(value.view.buffer).toBe(value.shared);
  expect(value.view.byteOffset).toBe(4);
  expect(threads.getEnvironmentData("shared")).toBe(value.shared);
  const received = threads.receiveMessageOnPort(value.port)?.message as { shared: SharedArrayBuffer; view: Int32Array };
  expect(received.view.buffer).toBe(received.shared);
  expect([received.view.byteOffset, received.view.length]).toEqual([4, 2]);
  expect(threads.receiveMessageOnPort(value.port)).toBeUndefined();
  Atomics.store(value.view, 0, 42);
  expect(Atomics.load(view, 0)).toBe(42);
  expect(Atomics.load(received.view, 0)).toBe(42);
  expect(saidOnline(f.frames)).toHaveLength(1);
  f.host.exit(0); f.host.exit(7);
  expect(f.closes).toBe(1);
  expect(f.exits).toEqual([0]);
});

test("without shared memory a worker starts at once, and without the page's port it can't get any", () => {
  const sender = sourcePorts(), ordinary = initialGraph(sender, { value: 42 });
  ordinary.commit();
  const f = start(ordinary.graph);
  expect(f.internal.workerStartup).toBeUndefined();
  expect(f.entries).toEqual([{ value: 42 }]);
  const shared = initialGraph(sharingSender(), new SharedArrayBuffer(8));
  shared.commit();
  const rejected = start(shared.graph);
  expect(rejected.entries).toEqual([]);
  expect(rejected.exits).toEqual([70]);
});

for (const failure of ["parent ends", "preload throws"] as const) test(`when its ${failure} during the start, a worker never runs its script`, async () => {
  const plan = initialGraph(sharingSender(), new SharedArrayBuffer(8)), { port, deliver } = objectPort();
  plan.commit();
  const f = start(plan.graph, port, { execArgv: failure === "preload throws" ? ["--require=bad"] : [],
    preload() { throw new Error("preload failed"); } });
  const ready = f.internal.workerStartup?.ready;
  deliver(failure === "parent ends" ? null : plan.graph.objects);
  f.internal.workerPump?.();
  await expect(ready).rejects.toThrow();
  await tick();
  expect(f.entries).toEqual([]);
  expect(f.exits).toEqual([1]);
  expect(f.failures).toHaveLength(1);
  expect(f.closes).toBe(1);
  expect(saidOnline(f.frames)).toEqual([]);
  expect(f.host.pendingAsync).toBe(0);
});

test("a worker that ends while it waits for shared memory isn't revived when it comes", async () => {
  const plan = initialGraph(sharingSender(), new SharedArrayBuffer(8)), { port, deliver } = objectPort();
  plan.commit();
  const f = start(plan.graph, port), ready = f.internal.workerStartup?.ready;
  f.host.exit(143); f.host.exit(0);
  deliver(plan.graph.objects);
  f.internal.workerPump?.();
  await expect(ready).rejects.toThrow("cancelled");
  await tick();
  expect(f.entries).toEqual([]);
  expect(f.exits).toEqual([143]);
  expect(f.failures).toEqual([]);
  expect(f.closes).toBe(1);
  expect(f.host.pendingAsync).toBe(0);
});

function linkedChannel(input: BunWasm.WorkerFrame[], output: BunWasm.WorkerFrame[]): Channel {
  return {
    send(frame) { output.push(frame); },
    pump(receive) {
      const frames = input.splice(0);
      for (const frame of frames) receive(frame);
      return frames.length > 0;
    },
    take: () => input.shift() ?? null,
    subscriptions: () => new Uint8Array(), drain() {}, close() {}, pending: false, partial: false, held: false, holds: () => false, ended: false,
  };
}
function linkedWorker() {
  const parent = sourcePorts(), control = new parent.MessageChannel();
  cleanup.add(() => { control.port1.close(); control.port2.close(); });
  const plan = parent.codec.prepare([null, [], control.port2], [control.port2]);
  plan.commit();
  const upward: BunWasm.WorkerFrame[] = [], downward: BunWasm.WorkerFrame[] = [];
  const parentChannel = linkedChannel(upward, downward), childChannel = linkedChannel(downward, upward);
  parentChannel.send({ kind: "start", body: { graph: plan.graph } });
  parent.__fixtureChild(parentChannel, plan.graph);
  const child = sourcePorts({ channel: childChannel });
  child.initialize(); parent.pump();
  cleanup.add(() => child.parentPort.close());
  const reply = new child.MessageChannel();
  cleanup.add(() => { reply.port1.close(); reply.port2.close(); });
  child.parentPort.postMessage(reply.port1, [reply.port1]);
  const moving = upward.find(frame => frame.body?.kind === "moving");
  if (!moving) throw new Error("Missing the frame of the transfer");
  parent.pump();
  const port = parent.receiveMessageOnPort(control.port1)?.message;
  if (!(port instanceof parent.MessagePort)) throw new Error("Missing transferred child port");
  cleanup.add(() => port.close());
  return { parent, child, control, reply, port, moving, childChannel };
}
test("a port that a worker has given away belongs to its new owner", () => {
  const { parent, child, reply, port } = linkedWorker();
  port.postMessage(9); child.pump();
  expect(child.receiveMessageOnPort(reply.port2)).toEqual({ message: 9 });
  reply.port2.postMessage("echo 9"); parent.pump();
  expect(parent.receiveMessageOnPort(port)).toEqual({ message: "echo 9" });
});

test("a returned port retains queued replies when its creator exits", () => {
  const { parent, childChannel, reply, port } = linkedWorker();
  reply.port2.postMessage("before exit");
  childChannel.send({ kind: "up", body: { kind: "gone", path: [0] } });
  parent.pump();
  expect(parent.receiveMessageOnPort(port)).toEqual({ message: "before exit" });
  expect(parent.receiveMessageOnPort(port)).toBeUndefined();
});

test("port ownership accepts a new transfer version and ignores an older moving replay", () => {
  const { parent, child, control, reply, port, moving, childChannel } = linkedWorker();
  control.port1.postMessage(port, [port]); child.pump(); parent.pump();
  const returned = child.receiveMessageOnPort(child.parentPort)?.message;
  if (!(returned instanceof child.MessagePort)) throw new Error("Missing port transferred back to its creator");
  cleanup.add(() => returned.close());
  child.parentPort.postMessage(returned, [returned]); parent.pump();
  const latest = parent.receiveMessageOnPort(control.port1)?.message;
  if (!(latest instanceof parent.MessagePort)) throw new Error("Missing next-generation port");
  cleanup.add(() => latest.close());
  childChannel.send(moving); parent.pump();
  reply.port2.postMessage("latest owner"); parent.pump();
  expect(parent.receiveMessageOnPort(latest)).toEqual({ message: "latest owner" });
});

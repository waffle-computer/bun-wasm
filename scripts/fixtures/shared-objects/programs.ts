import { type ConnectedProgram, shareObjects } from "../../../web/src/shared-objects/page";
import { type ObjectPort, openObjectPort } from "../../../web/src/shared-objects/program";
import type { FromProgram } from "../../../web/src/shared-objects/protocol";
import type { Channel } from "./runtime-types";
import { sourceChannel, sourcePorts, type SourcePort, type TransferHooks } from "./source-runtime";

/** Long enough for messages that are under way between two ports of this thread. */
export const tick = () => new Promise<void>(resolve => setTimeout(resolve, 5));

/** Lets the programs go on until this is so. It throws after a time in which only a hang isn't over. */
export async function until(isSo: () => boolean, pump: () => void): Promise<void> {
  const end = Date.now() + 20_000;
  for (pump(); !isSo(); pump()) {
    if (Date.now() > end) throw new Error("It never came to that");
    await tick();
  }
}

export interface TestProgram {
  readonly port: MessagePort;
  readonly wasKilled: boolean;
  /** Says something to the page without the rules that Bun keeps. */
  say(message: FromProgram | object | null): void;
  end(): void;
}
export interface TestProcess {
  readonly pid: number;
  readonly identity: symbol;
  /**
   * Connects a program to the page. Each one after the first is what an `exec` starts. WebKit can't stop one that computes in
   * WebAssembly of its own, so the page never hears that it `endsWhenKilled`.
   */
  run(options?: { endsWhenKilled?: boolean }): TestProgram;
}

/** A page, and processes whose programs it gets from the kernel. */
export function testKernel(cleanup: Set<() => void>) {
  const connect = shareObjects();
  let nextPid = 100;
  function run(pid: number, process: symbol, parent: symbol, endsWhenKilled = true): TestProgram {
    const { port1, port2 } = new MessageChannel(), life = new AbortController();
    let wasKilled = false;
    function end() {
      life.abort();
      port2.close();
    }
    cleanup.add(end);
    connect({ pid, process, parent, port: port1, ended: life.signal, kill() { wasKilled = true; if (endsWhenKilled) end(); } } satisfies ConnectedProgram);
    return { port: port2, get wasKilled() { return wasKilled; }, say: message => port2.postMessage(message), end };
  }
  return {
    start(parent?: TestProcess): TestProcess {
      const pid = nextPid++, identity = Symbol(`process ${pid}`), parentIdentity = parent?.identity ?? Symbol("shell");
      return { pid, identity, run: ({ endsWhenKilled } = {}) => run(pid, identity, parentIdentity, endsWhenKilled) };
    },
  };
}

const EAGAIN = -6;
/** One way of a pipe pair. */
function pipe() {
  const chunks: Uint8Array[] = [];
  let hasWriter = true;
  let room = () => Infinity, see = (_bytes: Uint8Array) => {};
  return {
    write(bytes: Uint8Array) {
      see(bytes);
      const taken = Math.min(room(), bytes.length);
      if (taken === 0) return EAGAIN;
      chunks.push(bytes.slice(0, taken));
      return taken;
    },
    /** How many bytes a write may put in. */
    limit(bytes: () => number) { room = bytes; },
    /** Hears what every write brings, taken or not. */
    watch(watcher: (bytes: Uint8Array) => void) { see = watcher; },
    read: () => chunks.shift() ?? (hasWriter ? EAGAIN : 0),
    close() { hasWriter = false; },
    /** Takes what is in it, as if it hadn't been written yet. */
    take: () => chunks.splice(0),
    put(parts: readonly Uint8Array[]) { chunks.push(...parts); },
  };
}
function pipeNatives(input: ReturnType<typeof pipe>, output: ReturnType<typeof pipe>, whileWaiting = () => {}) {
  return {
    procRead: () => input.read(),
    procWriteOnce: (_fd: number, bytes: Uint8Array) => output.write(bytes),
    procWriteResult() { throw new Error("Every write answers here"); },
    procClose(fd: number) { if (fd === 1) output.close(); return 0; },
    procPoll() { whileWaiting(); return 1; },
  };
}

type SourceProgram = ReturnType<typeof sourcePorts>;
interface PairHooks extends TransferHooks {
  /** How many bytes a write to the worker puts in. */
  room?: number;
  /** Runs when the worker's process is there, and nothing of its runtime has run yet. */
  beforeStart?(parent: SourceProgram, toChild: SourcePort): void;
}
/** A program that starts workers: the runtime's own sources, pipes between them, and the page beside them. */
export function workerGroup(cleanup: Set<() => void>, hooks: PairHooks = {}) {
  const kernel = testKernel(cleanup), parentProcess = kernel.start(), parentProgram = parentProcess.run();
  const parentObjects: ObjectPort = openObjectPort(parentProgram.port);
  const parent = sourcePorts({ sharedObjects: parentObjects, ...hooks });
  cleanup.add(() => parent.__fixtureShutdown());
  let workers = 0;
  function start(workerData: unknown = null) {
    const id = workers++, childProcess = kernel.start(parentProcess), childProgram = childProcess.run();
    const upward = pipe(), downward = pipe(), { room = Infinity } = hooks;
    downward.limit(() => room);
    const childObjects: ObjectPort = openObjectPort(childProgram.port);
    const { port1, port2 } = new parent.MessageChannel();
    const plan = parent.codec.prepare([workerData, [], port2], [port2]);
    const parentChannel = sourceChannel(pipeNatives(upward, downward, hooks.whileWaiting), parentObjects.linkToWorker(childProcess.pid));
    plan.commit();
    parentChannel.send({ kind: "start", body: { graph: plan.graph } });
    parent.__fixtureChild(parentChannel, plan.graph, id);
    hooks.beforeStart?.(parent, port1);
    let childChannel!: Channel;
    const child = sourcePorts({ sharedObjects: childObjects, route: [id], whileWaiting: () => parent.pump(), beforeDetach: hooks.beforeDetach, channel: own => childChannel = sourceChannel(pipeNatives(downward, upward), own) });
    child.initialize();
    cleanup.add(() => child.__fixtureShutdown());
    return { child, toChild: port1, childProgram, childProcess, parentChannel, childChannel, upward, downward };
  }
  return { parent, parentProgram, stock: parentObjects.stock, start };
}
/** A program and its worker. */
export function workerPair(cleanup: Set<() => void>, workerData: unknown = null, hooks: PairHooks = {}) {
  const { parent, parentProgram, stock, start } = workerGroup(cleanup, hooks), worker = start(workerData);
  return { ...worker, parent, parentProgram, stock, pump() { parent.pump(); worker.child.pump(); parent.pump(); } };
}

/** What a port says about messages that it couldn't read. */
export function errors(port: SourcePort): unknown[] {
  const list: unknown[] = [];
  port.on("messageerror", error => list.push(error));
  return list;
}

/** Messages of a port in the order in which they were delivered. */
export function received(port: SourcePort): unknown[] {
  const messages: unknown[] = [];
  port.on("message", message => messages.push(message));
  return messages;
}

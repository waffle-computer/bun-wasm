// Source runtimes standing in for guests, wired by real Waffle pipes as spawn wires them. Used by
// the shared-group lane tests and by the tests of the order between ports and broadcasts.
import { PipeController, type PipeEndpoint } from "../../../node_modules/waffle/proc/pipes.ts";
import { createGroupLaneModel, groupSharedObjects } from "./group-lanes";
import { sourceChannels, sourcePorts, type TransferHooks } from "./source-runtime";

/** What a test must close; `closeRuntimes` runs it after each test. */
export const cleanup = new Set<() => void>();
export function closeRuntimes() { for (const close of cleanup) close(); cleanup.clear(); pipeFault.next = null; }

type Trace = { from: string; text: string }[];
/** Makes the next control-pipe write of any guest fail before it ran, or after it ran and before its reply. */
export const pipeFault: { next: "before" | "after" | null } = { next: null };
/**
 * One guest's pipe natives, as its core has them: every control channel the guest opens writes
 * through the same natives by descriptor, the channels share one worker_channel module, and the
 * core keeps a single last write attempt for the whole guest.
 */
function guestPipes(trace: Trace) {
  const ends = new Map<number, { endpoint: PipeEndpoint; from: string }>();
  let last = { fd: 0, token: 0, result: 0 };
  let nextFd = 3;
  const end = (fd: number) => {
    const found = ends.get(fd);
    if (!found) throw new Error(`Unknown descriptor ${fd}`);
    return found;
  };
  const channels = sourceChannels({
    procRead(fd: number) {
      const buffer = new Uint8Array(65536);
      const read = end(fd).endpoint.tryRead([buffer]);
      return read > 0 ? buffer.slice(0, read) : read;
    },
    procWriteOnce(fd: number, bytes: Uint8Array, token: number) {
      const failing = pipeFault.next;
      pipeFault.next = null;
      if (failing === "before") throw new Error("core data allocation failed");
      trace.push({ from: end(fd).from, text: Buffer.from(bytes).toString("utf8") });
      last = { fd, token, result: end(fd).endpoint.tryWrite([bytes]) };
      if (failing === "after") throw new Error("core data allocation failed");
      return last.result;
    },
    procWriteResult: (fd: number, high: number, low: number) => last.fd === fd && last.token === high * 2 ** 32 + low ? last.result : -(2 ** 63),
    procPoll: () => new Uint8Array(0),
    procClose() {},
  });
  /** Opens one of this guest's channels over a pipe pair; `from` labels what it writes in the trace. */
  return function open(input: PipeEndpoint, output: PipeEndpoint, from: string) {
    const [inputFd, outputFd] = [nextFd++, nextFd++];
    ends.set(inputFd, { endpoint: input, from });
    ends.set(outputFd, { endpoint: output, from });
    return channels.open(inputFd, outputFd);
  };
}

/**
 * Pipes as spawn creates them: the child's reader is retained before the parent's closes, so
 * the pipe to the child relays and its relay is never serviced. `direct` keeps one reader, for
 * cases about what the parent sends the child rather than about lane visibility.
 */
function spawnPipes(pid: number, trace: Trace, direct: boolean, parentOpen: ReturnType<typeof guestPipes>) {
  const down = new PipeController({ capacity: 65536, relay: "manual" });
  const parentWrite = down.retain(1, "write");
  const original = direct ? undefined : down.retain(1, "read");
  const childRead = down.retain(pid, "read");
  original?.close();
  const up = new PipeController({ capacity: 65536 });
  const childWrite = up.retain(pid, "write");
  const parentRead = up.retain(1, "read");
  cleanup.add(() => { for (const end of [parentWrite, childRead, childWrite, parentRead]) end.close(); down.dispose?.(); up.dispose?.(); });
  return {
    parentWrite, childRead,
    parent: parentOpen(parentRead, parentWrite, `parent to ${pid}`),
    child: guestPipes(trace)(childRead, childWrite, `child ${pid}`),
  };
}

export type Runtime = ReturnType<typeof sourcePorts>;

/** `realLoop` gives every guest the runtime's own I/O loop (net.js) in place of a bare waiter. */
export function group(options: { realLoop?: boolean; child?: TransferHooks } & TransferHooks = {}) {
  const model = createGroupLaneModel();
  const trace: Trace = [];
  const rootLanes = model.member(1);
  const root = sourcePorts({ sharedObjects: groupSharedObjects(rootLanes), core: rootLanes.natives, beforeTransfer: options.beforeTransfer, beforeDetach: options.beforeDetach, settled: options.settled, realLoop: options.realLoop });
  cleanup.add(() => root.__fixtureShutdown());
  const rootOpen = guestPipes(trace);
  let next = 2;
  /** Starts a child whose workerData is `data`, carrying `transfer` and its parent port. */
  function spawn(data: unknown = null, transfer: unknown[] = [], direct = false) {
    const pid = next++;
    const id = pid - 2;
    const pipes = spawnPipes(pid, trace, direct, rootOpen);
    const lanes = model.member(pid);
    const { port1, port2 } = new root.MessageChannel();
    const cell = rootLanes.cell();
    const plan = root.codec.prepare([data, [], port2], transfer.concat([port2]), [], { kind: "cell", cell });
    plan.commit();
    root.__fixtureChild(pipes.parent, plan.graph, id);
    const child: Runtime = sourcePorts({ ...options.child, sharedObjects: groupSharedObjects(lanes), core: lanes.natives, channel: pipes.child, graph: plan.graph, route: [id], lanes: { ledger: 4096, cell }, realLoop: options.realLoop });
    cleanup.add(() => child.__fixtureShutdown());
    child.initialize();
    return { child, port: port1, pipes, cell, pid };
  }
  return { model, trace, root, rootLanes, spawn };
}

/** The same wiring on an engine without a shared group: port messages travel on the control pipes. */
export function pipeGroup() {
  const trace: Trace = [];
  const root = sourcePorts();
  cleanup.add(() => root.__fixtureShutdown());
  const rootOpen = guestPipes(trace);
  let next = 2;
  function spawn(data: unknown = null, transfer: unknown[] = []) {
    const pid = next++, id = pid - 2;
    const pipes = spawnPipes(pid, trace, true, rootOpen);
    const { port1, port2 } = new root.MessageChannel();
    const plan = root.codec.prepare([data, [], port2], transfer.concat([port2]), []);
    plan.commit();
    root.__fixtureChild(pipes.parent, plan.graph, id);
    const child = sourcePorts({ channel: pipes.child, graph: plan.graph, route: [id] });
    cleanup.add(() => child.__fixtureShutdown());
    child.initialize();
    return { child, port: port1, pipes };
  }
  return { root, spawn };
}

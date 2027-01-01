import assert from "node:assert/strict";
import { once } from "node:events";
import { Worker } from "node:worker_threads";
import { DescriptorTable, WorkerProcessClient, type WorkerProcessTransport } from "waffle/adapter/worker";
import { guest } from "../../../scripts/fixtures/shared-objects/executor-guest.ts";
import { NodeProcessBroker } from "../../scripts/node-spawn.ts";

const hold = process.argv[2];
assert(hold === "start" || hold === "exit");
const gate = new Int32Array(new SharedArrayBuffer(4));
const launched = Promise.withResolvers<HeldWorker>();

class HeldWorker extends Worker {
  readonly held: Promise<unknown>;
  readonly ended: Promise<number>;
  constructor(module: WebAssembly.Module, transport: WorkerProcessTransport) {
    super(new URL("./node-collected-worker.ts", import.meta.url), { workerData: {
      hold, gate: gate.buffer, module, adapter: "wasi", transport, request: { executable: "/bin/sh", argv: ["sh"], env: {}, cwd: "/", fds: [], job: -1 },
      settings: { wasmPath: "unused.wasm", engines: {}, stackMb: 32, withNet: false,
        preopens: {}, env: {}, args: [], context: "native", modules: "store" },
    } });
    this.held = once(this, "message");
    this.ended = once(this, "exit").then(([code]) => code);
  }
  /** The supervisor stops a worker once its exit is confirmed. This stop arrives after the worker's own end. */
  override terminate(): Promise<number> { return this.ended; }
  stop(): Promise<number> { return super.terminate(); }
}

const module = guest(0);
const descriptors = new DescriptorTable();
const broker = new NodeProcessBroker({
  module,
  launch(_context, transport) {
    const worker = new HeldWorker(module, transport);
    launched.resolve(worker);
    return worker;
  },
});
let worker: HeldWorker | undefined;
try {
  const parent = new WorkerProcessClient({ transport: { ...broker.root, resources: [], bindings: [] }, descriptors,
    codec: { export() { throw new Error("unexpected export"); }, import() { throw new Error("unexpected import"); }, discard() {} },
    postMessage: message => { void broker.broker.handle(message, 1); },
  });
  const pid = parent.spawn(1, { executable: "/bin/bun", argv: ["bun"], env: {}, cwd: "/", job: -1, fds: [] });
  worker = await launched.promise;
  await worker.held;
  if (hold === "start") broker.supervisor.exit(pid, 0);
  let collected = parent.wait(1, pid);
  while (!collected) {
    await new Promise(resolve => setTimeout(resolve, 1));
    collected = parent.wait(1, pid);
  }
  Atomics.store(gate, 0, 1);
  Atomics.notify(gate, 0);
  console.log(JSON.stringify({ collected, code: await worker.ended }));
} finally {
  await worker?.stop();
  await broker.dispose();
  descriptors.dispose();
}

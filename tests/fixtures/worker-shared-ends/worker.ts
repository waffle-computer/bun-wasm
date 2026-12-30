import { once } from "node:events";
import { parentPort, Worker, workerData } from "node:worker_threads";

const port = parentPort!;
const roles: Record<string, () => void> = {
  leaves() {
    for (let index = 0; index < workerData.count; index++) {
      const view = new Int32Array(new SharedArrayBuffer(4));
      view[0] = index;
      port.postMessage(view);
    }
    process.exit(3);
  },
  echoes() { port.on("message", view => port.postMessage(view)); },
  async "starts a worker"() {
    const { view } = workerData;
    Atomics.store(view, 0, 1);
    const own = new Worker(new URL(import.meta.url), { workerData: { role: "is last", view } });
    await once(own, "message");
    port.postMessage("done");
    port.on("message", () => {});
  },
  "is last"() {
    Atomics.store(workerData.view, 1, workerData.view[0] + 1);
    port.postMessage(workerData.view);
  },
};
roles[workerData.role]!();

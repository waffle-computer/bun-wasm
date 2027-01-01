import { parentPort, workerData } from "node:worker_threads";
import { WorkerProcessClient } from "waffle/adapter/worker";

/** Runs the real Node host worker, held at one point until the parent has collected its process. */
const { hold, gate: buffer } = workerData as { hold: string; gate: SharedArrayBuffer };
const gate = new Int32Array(buffer);

function holdUntilCollected(): void {
  parentPort!.postMessage({ type: "held" });
  Atomics.wait(gate, 0, 0);
}

if (hold === "start") holdUntilCollected();
else {
  // The host has settled the outcome here, and reports the exit next.
  const report = WorkerProcessClient.prototype.exit;
  WorkerProcessClient.prototype.exit = function (code) {
    holdUntilCollected();
    report.call(this, code);
  };
}
await import("../../scripts/node-host.ts");

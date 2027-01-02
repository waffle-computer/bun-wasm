// A pool whose worker stands in Atomics.wait between two tasks, as piscina's does, while each task has a new signal and a port.
import { equal } from "node:assert/strict";
import { once } from "node:events";
import { MessageChannel, Worker } from "node:worker_threads";

const tasks = new Int32Array(new SharedArrayBuffer(4));
const worker = new Worker(new URL("./worker.ts", import.meta.url));
worker.postMessage(tasks);
await once(worker, "message");

for (let number = 1; number <= 40; number++) {
  const signal = new Int32Array(new SharedArrayBuffer(4)), result = new Int32Array(new SharedArrayBuffer(8));
  const { port1, port2 } = new MessageChannel();
  port1.on("message", (question: number) => {
    port1.postMessage(question * 2);
    Atomics.store(signal, 0, 1);
    Atomics.notify(signal, 0);
  });
  worker.postMessage({ number, signal, result, port: port2 }, [port2]);
  Atomics.add(tasks, 0, 1);
  Atomics.notify(tasks, 0);
  const [answer] = await once(worker, "message");
  equal(answer, number * 2);
  equal(result[1], number * 2);
  port1.close();
}
await worker.terminate();
console.log("tasks for a worker that waits: pass");

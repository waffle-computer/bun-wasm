import { once } from "node:events";
import { getEnvironmentData, parentPort, Worker, workerData } from "node:worker_threads";
import { bufferOf, sizeOf, type Start } from "./data.ts";

const { name, buffer, text, port, flag, nested } = workerData as Start;
const seen = [name, buffer ? sizeOf(buffer) : 0, text?.length ?? 0, String(getEnvironmentData("text")).length];
if (flag) {
  Atomics.store(flag, 0, seen[1] as number);
  Atomics.notify(flag, 0);
}
port?.postMessage(`${name} has its port`);
port?.close();
parentPort!.postMessage(seen);

async function startOwn(size: number) {
  const own = new Worker(new URL(import.meta.url), { workerData: { name: "nested", buffer: bufferOf(size), text } satisfies Start });
  own.on("message", message => parentPort!.postMessage(message));
  own.postMessage("the first message");
  await once(own, "exit");
}
parentPort!.on("message", async message => {
  if (nested) await startOwn(nested);
  parentPort!.postMessage(`${name} got ${message}`);
  parentPort!.close();
});

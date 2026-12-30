// `workerData` and environment data of any size are there when the worker's script begins.
import { once } from "node:events";
import { MessageChannel, setEnvironmentData, Worker } from "node:worker_threads";
import { bufferOf, MiB, type Start } from "./data.ts";

const script = new URL("./worker.ts", import.meta.url);
/** The first message is posted at once, while the data can still be on its way. */
async function run(workerData: Start, transferList: (ArrayBuffer | MessagePort)[] = []) {
  const worker = new Worker(script, { workerData, transferList: transferList as never }), messages: unknown[] = [];
  worker.on("message", message => messages.push(message));
  worker.on("error", error => messages.push(String(error)));
  worker.postMessage("the first message");
  await once(worker, "exit");
  for (const message of messages) console.log(JSON.stringify(message));
}

setEnvironmentData("text", "small");
for (const size of [60_000, 120_000, MiB]) await run({ name: `${size} bytes`, buffer: bufferOf(size) });

const large = bufferOf(100 * MiB + 1);
await run({ name: "large", buffer: large }, [large]);
console.log("given away:", large.byteLength === 0);

const { port1, port2 } = new MessageChannel(), told = once(port1, "message");
await run({ name: "with a port", buffer: bufferOf(5 * MiB), port: port2 as never }, [port2 as never]);
console.log((await told)[0]);

setEnvironmentData("text", "é😀".repeat(MiB));
await run({ name: "outer", text: "x".repeat(2 * MiB), nested: 3 * MiB });

// The program stands still from the next line on, and the worker needs the rest of its data all the same.
const flag = new Int32Array(new SharedArrayBuffer(4));
const last = new Worker(script, { workerData: { name: "asked", flag, buffer: bufferOf(5 * MiB) } satisfies Start });
console.log("the program waited:", Atomics.wait(flag, 0, 0, 60_000) !== "timed-out", Atomics.load(flag, 0));
await last.terminate();

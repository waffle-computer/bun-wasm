// Messages that are large as text, both ways, and what becomes of one that is too large.
import { once } from "node:events";
import { Worker } from "node:worker_threads";
import { bytesOf, isWhole, MiB, type Reply, type Task } from "./bytes.ts";

const worker = new Worker(new URL("./worker.ts", import.meta.url));
worker.on("messageerror", error => console.log("messageerror", error));
worker.on("error", error => console.log("error", error));

async function ask(task: Task, transfer: ArrayBuffer[] = []): Promise<Reply> {
  const answer = once(worker, "message");
  worker.postMessage(task, transfer);
  const [reply] = await answer as [Reply];
  return reply;
}

for (const size of [70 * MiB, 119 * MiB + 1]) {
  const { buffer } = bytesOf(size), name = `${Math.floor(size / MiB)} MiB`;
  const down = await ask({ value: buffer }, [buffer]);
  console.log(`a buffer of ${name} to the worker: whole ${down.isWhole}, given away ${buffer.byteLength === 0}`);
  const up = await ask({ wanted: size });
  console.log(`a buffer of ${name} from the worker: whole ${isWhole(up.value, size)}`);
}

const text = "é😀".repeat(25 * MiB), echo = await ask({ value: text });
console.log(`75 MiB of text to the worker and back: same ${echo.value === text}`);

const kept = new ArrayBuffer(121 * MiB);
try {
  worker.postMessage({ value: kept } satisfies Task, [kept]);
  console.log("121 MiB can be sent");
} catch (error) {
  console.log(`a buffer of 121 MiB: ${(error as Error).name}, kept ${kept.byteLength === 121 * MiB}`);
}
const refusal = await ask({ wanted: 121 * MiB });
console.log(`the same in the worker: ${refusal.refusal}`);
console.log(`the next message: ${(await ask({ value: "next" })).value}`);
await worker.terminate();

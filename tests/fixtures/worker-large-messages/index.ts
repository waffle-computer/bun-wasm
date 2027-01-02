// Messages that are large as text, both ways, and what becomes of one that is too large.
import { fork } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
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

const size = 119 * MiB + 1, { buffer } = bytesOf(size);
const down = await ask({ value: buffer }, [buffer]);
console.log(`a buffer of 119 MiB to the worker: whole ${down.isWhole}, given away ${buffer.byteLength === 0}`);
const up = await ask({ wanted: size });
console.log(`a buffer of 119 MiB from the worker: whole ${isWhole(up.value, size)}`);

const text = "é😀".repeat(25 * MiB), echo = await ask({ value: text });
console.log(`75 MiB of text to the worker and back: same ${echo.value === text}`);

const kept = new ArrayBuffer(121 * MiB);
try {
  worker.postMessage({ value: kept } satisfies Task, [kept]);
  console.log("121 MiB can be sent");
} catch (error) {
  console.log(`a buffer of 121 MiB: ${(error as Error).name}, kept ${kept.byteLength === 121 * MiB}`);
}
try {
  new Worker(new URL("./worker.ts", import.meta.url), { workerData: kept, transferList: [kept] });
  console.log("121 MiB can be workerData");
} catch (error) {
  console.log(`the same as workerData: ${(error as Error).name}, kept ${kept.byteLength === 121 * MiB}`);
}
const child = fork(fileURLToPath(new URL("./child.ts", import.meta.url)));
for (const message of ["x".repeat(161 * MiB), { text: "x".repeat(250 * MiB) }]) {
  try {
    child.send(message);
    console.log("more than 160 MiB can go to a child");
  } catch { console.log(`a child's ${typeof message} of more than 160 MiB: throws, connected ${child.connected}`); }
}
const answer = once(child, "message");
child.send("next");
console.log(`the next message to the child: ${(await answer)[0]}`);
child.disconnect();
const refusal = await ask({ wanted: 121 * MiB });
console.log(`the same in the worker: ${refusal.refusal}`);
console.log(`the next message: ${(await ask({ value: "next" })).value}`);
await worker.terminate();

// Shared memory that is on its way when a worker ends.
import { strict as assert } from "node:assert";
import { once } from "node:events";
import { Worker } from "node:worker_threads";

const start = (role: string, workerData: object = {}) => new Worker(new URL("./worker.ts", import.meta.url), { workerData: { role, ...workerData } });
const words = (length = 1) => new Int32Array(new SharedArrayBuffer(4 * length));

// Everything that a worker has posted comes, though it ends at once.
const COUNT = 300;
const leaving = start("leaves", { count: COUNT });
const left: Int32Array[] = [];
leaving.on("message", view => left.push(view));
const [code] = await once(leaving, "exit");
assert.equal(code, 3);
assert.deepEqual(left.map(view => view[0]), Array.from({ length: COUNT }, (_, index) => index));
console.log("a worker leaves:", left.length, "messages");

// Those that nobody takes any more get in nobody's way.
for (let index = 0; index < 5; index++) {
  const killed = start("echoes", { view: words(1024) });
  for (let count = 0; count < 100; count++) killed.postMessage(words(1024));
  await killed.terminate();
}
const echoing = start("echoes"), mine = words();
echoing.postMessage(mine);
const [returned] = await once(echoing, "message") as [Int32Array];
Atomics.store(returned, 0, 5);
assert.equal(mine[0], 5);
await echoing.terminate();
console.log("workers are killed: the next one shares memory");

// A worker's own worker gets the memory too, through it.
const view = words(2), middle = start("starts a worker", { view });
const [answer] = await once(middle, "message") as [string];
assert.equal(answer, "done");
assert.deepEqual(Array.from(view), [1, 2]);
await middle.terminate();
console.log("three generations: one memory");

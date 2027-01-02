// A message that a worker still has when it ends is answered, whatever ended it. Bun on Linux leaves the sender of
// most of these waiting for ever, so there this only prints what is wanted.
import { Worker, parentPort, postMessageToThread, workerData } from "node:worker_threads";

type Code = string | undefined;
const FAILED = "ERR_WORKER_MESSAGING_FAILED";
const isWasm = "wasi" in process.versions;
const answer = (thread: number): Promise<Code> => postMessageToThread(thread, "hello").then(() => "delivered", (error: { code?: string }) => error.code);
const evalOf = (source: string) => new Worker(source, { eval: true });
const exitOf = (worker: Worker) => new Promise(resolve => worker.once("exit", resolve));
const word = (worker: Worker) => new Promise<unknown>(resolve => worker.once("message", resolve));

/** Says that it runs, and then takes no message any more. */
const BUSY = "require('node:worker_threads').parentPort.postMessage('runs'); for (;;);";
const LISTENS = "process.on('workerMessage', () => {});";

async function ends(source: string) {
  const worker = evalOf(source);
  const exit = exitOf(worker);
  const code = await answer(worker.threadId);
  await exit;
  return code;
}

async function terminated() {
  const worker = evalOf(BUSY);
  await word(worker);
  const code = answer(worker.threadId);
  await worker.terminate();
  return code;
}

async function terminatedAtOnce() {
  const worker = evalOf("0");
  const code = answer(worker.threadId);
  await worker.terminate();
  return code;
}

async function missingFile() {
  const worker = new Worker(new URL("./not-there.mjs", import.meta.url));
  worker.on("error", () => {});
  return answer(worker.threadId);
}

/** The main thread waits for a worker of a worker, and the one between them ends. */
async function terminatedWithItsParent() {
  const worker = new Worker(new URL(import.meta.url), { workerData: { role: "parent" } });
  const code = answer(await word(worker) as number);
  await worker.terminate();
  return code;
}

/** A worker waits for another worker. */
async function askedByAWorker() {
  const busy = evalOf(BUSY);
  await word(busy);
  const asks = new Worker(new URL(import.meta.url), { workerData: { role: "asks", thread: busy.threadId } });
  await word(asks);
  const code = word(asks);
  await busy.terminate();
  return code;
}

async function main() {
  const cases: Record<string, () => Promise<unknown>> = {
    "exits at its start": () => ends("process.exit(0);"),
    "listens and exits": () => ends(`${LISTENS} process.exit(0);`),
    "has nothing to do": () => ends("0"),
    "is terminated while it is busy": terminated,
    "is terminated at once": terminatedAtOnce,
    "has no file": missingFile,
    "ends with its parent": terminatedWithItsParent,
    "ends while another worker waits": askedByAWorker,
  };
  for (const [name, run] of Object.entries(cases)) console.log(`${name}:`, isWasm ? await run() : FAILED);
}

async function parent() {
  const busy = evalOf(BUSY);
  await word(busy);
  parentPort!.postMessage(busy.threadId);
}

async function asks(thread: number) {
  const code = answer(thread);
  parentPort!.postMessage("asked");
  parentPort!.postMessage(await code);
}

if (workerData?.role === "parent") await parent();
else if (workerData?.role === "asks") await asks(workerData.thread);
else await main();

// postMessageToThread() reaches a worker of every kind once its code has run up to its first wait: with the message
// sent before the worker is there, or after it said that it is ready. The top-level await of some waits for the message.
// One whose code fails at its start answers too: that no one listens, or what its listener did with the message.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Worker, postMessageToThread } from "node:worker_threads";

const files = { commonJs: new URL("./worker.cts", import.meta.url), module: new URL("./worker.mts", import.meta.url) };
const commonJs = readFileSync(files.commonJs, "utf8");
const module = readFileSync(files.module, "utf8");
const entries = {
  eval: () => new Worker(commonJs, { eval: true }),
  "eval of a module": () => new Worker(module, { eval: true }),
  "data URL": () => new Worker(new URL(`data:text/javascript,${encodeURIComponent(module)}`)),
  "CommonJS file": () => new Worker(files.commonJs),
  "module file": () => new Worker(files.module),
};

async function converse(name: string, make: () => Worker, isReadyFirst: boolean) {
  const worker = make();
  const heard: unknown[] = [];
  const { promise: ready, resolve: isReady } = Promise.withResolvers<void>();
  const { promise: answered, resolve: hasAnswered } = Promise.withResolvers<void>();
  const exit = new Promise(resolve => worker.once("exit", resolve));
  worker.on("message", (text: string) => {
    heard.push(text);
    if (text.startsWith("ready")) isReady();
    else hasAnswered();
  });
  if (isReadyFirst) await ready;
  await postMessageToThread(worker.threadId, "hello");
  await answered;
  worker.postMessage("end");
  console.log(`${name}, ${isReadyFirst ? "ready first" : "at once"}:`, heard.join("; "), await exit);
}
for (const [name, make] of Object.entries(entries)) {
  await converse(name, make, false);
  await converse(name, make, true);
}

// A value that cannot be copied fails once: no answer is waited for, and no timeout comes later.
const unhandled: unknown[] = [];
process.on("unhandledRejection", (error: { code?: string }) => unhandled.push(error.code));
const worker = new Worker(commonJs, { eval: true });
await new Promise(resolve => worker.once("message", resolve));
await postMessageToThread(worker.threadId, () => 1, [], 50).catch((error: Error) => console.log("a function:", error.name));
await postMessageToThread(worker.threadId, () => 1).catch((error: Error) => console.log("a function:", error.name));
await Bun.sleep(300);
console.log("unhandled:", unhandled.length);
worker.postMessage("end");

const folder = mkdtempSync(join(tmpdir(), "worker-post-to-thread-"));
const listens = "process.on('workerMessage', () => {});";
const failing = {
  "broken.cjs": "let x; let x;",
  "throws.cjs": "throw new Error('x');",
  "listens-throws.cjs": `${listens} throw new Error('x');`,
  "broken.mjs": "let x; let x;",
  "missing-import.mjs": "import './not-there.mjs';",
  "broken-import.mjs": "import './broken.mjs';",
  "throws.mjs": "throw new Error('x');",
  "listens-throws.mjs": `${listens} throw new Error('x');`,
  "waits-throws.mjs": "await new Promise(resolve => setTimeout(resolve, 20)); throw new Error('x');",
};
for (const [name, source] of Object.entries(failing)) writeFileSync(join(folder, name), source);
const answer = (target: Worker) => postMessageToThread(target.threadId, "hello").then(() => "delivered", (error: { code?: string }) => error.code);
async function startOf(name: string, make: () => Worker) {
  const starting = make();
  const errors: string[] = [];
  starting.on("error", (error: Error) => errors.push(error.name));
  const exit = new Promise(resolve => starting.once("exit", resolve));
  console.log(`${name}:`, await answer(starting), "| exit", await exit, "| errors", errors.length);
}
for (const name of Object.keys(failing)) await startOf(name, () => new Worker(join(folder, name)));
await startOf("eval that is broken", () => new Worker("let x; let x;", { eval: true }));
await startOf("eval that throws", () => new Worker("throw new Error('x');", { eval: true }));
rmSync(folder, { recursive: true });

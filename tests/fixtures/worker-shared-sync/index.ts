// A program that asks its worker and stands still until the answer is there, from the first call on.
import { equal, throws } from "node:assert/strict";
import worker_threads2, { Worker } from "node:worker_threads";

const { port1: mainPort, port2: workerPort } = new worker_threads2.MessageChannel();
const worker = new Worker(new URL("./worker.ts", import.meta.url), { workerData: { workerPort }, transferList: [workerPort], execArgv: [] });
let nextID = 0;
const applyProperties = (object: object, properties: object) => Object.assign(object, properties);

// From esbuild-wasm 0.25.12, lib/main.js, line 1939, with types and nothing else changed. Its transformSync and buildSync call it.
  let runCallSync = (command: string, args: unknown) => {
    let id = nextID++;
    let sharedBuffer = new SharedArrayBuffer(8);
    let sharedBufferView = new Int32Array(sharedBuffer);
    let msg = { sharedBuffer, id, command, args };
    worker.postMessage(msg);
    let status = Atomics.wait(sharedBufferView, 0, 0);
    if (status !== "ok" && status !== "not-equal") throw new Error("Internal error: Atomics.wait() failed: " + status);
    let { message: { id: id2, resolve, reject, properties } } = worker_threads2.receiveMessageOnPort(mainPort) as { message: { id: number; resolve?: unknown; reject?: Error; properties: object } };
    if (id !== id2) throw new Error(`Internal error: Expected id ${id} but got id ${id2}`);
    if (reject) {
      applyProperties(reject, properties);
      throw reject;
    }
    return resolve;
  };

equal(runCallSync("length", "x"), 1);
equal(runCallSync("double", "ab"), "abab");
// Longer than a pipe, in both directions.
const long = "z".repeat(300_000);
equal(runCallSync("length", long), long.length);
equal(runCallSync("double", long), long + long);
throws(() => runCallSync("fail", null), { message: "no", detail: 7 });
for (let index = 0; index < 50; index++) equal(runCallSync("length", "x".repeat(index)), index);
await worker.terminate();
console.log("synchronous calls: pass");

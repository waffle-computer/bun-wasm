import { parentPort } from "node:worker_threads";
parentPort.on("message", () => process.exit(0));
const got = new Promise(resolve => process.on("workerMessage", resolve));
parentPort.postMessage("ready, with fs " + typeof globalThis.fs);
parentPort.postMessage("got " + await got);

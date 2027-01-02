const { parentPort } = require("node:worker_threads");
parentPort.on("message", () => process.exit(0));
process.on("workerMessage", value => parentPort.postMessage("got " + value));
parentPort.postMessage("ready, with fs " + typeof globalThis.fs);

// Messages far bigger than a pipe, to a worker and to a child, and back.
import { Worker } from "node:worker_threads";
import { fork } from "node:child_process";
import { once } from "node:events";

const SIZE = 8 << 20;

const worker = new Worker(`
  const { parentPort } = require("node:worker_threads");
  parentPort.on("message", bytes => parentPort.postMessage({ bytes: bytes.map(byte => byte + 1), size: bytes.length }));
`, { eval: true });
const sent = new Uint8Array(SIZE).fill(6);
worker.postMessage(sent);
const [answer] = await once(worker, "message");
console.log("worker", answer.size === SIZE, answer.bytes.length === SIZE, answer.bytes.every((byte: number) => byte === 7));
await worker.terminate();

const child = fork(new URL("./child.cjs", import.meta.url).pathname);
child.send({ text: "é".repeat(SIZE / 2) });
const [reply] = await once(child, "message");
console.log("child", reply.size === SIZE / 2, reply.text === "ü".repeat(SIZE / 2));
child.disconnect();
console.log("exit", (await once(child, "exit"))[0]);

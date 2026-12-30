import { type MessagePort, parentPort } from "node:worker_threads";

interface Message { name: string; shared?: Int32Array; port?: MessagePort }

const names: string[] = [];
let reply: MessagePort | undefined;
parentPort!.on("message", ({ name, shared, port }: Message) => {
  names.push(name);
  if (shared) shared[0]!++;
  reply ??= port;
  if (name === "next") reply!.postMessage(names);
  if (name !== "close") return;
  parentPort!.postMessage("closes");
  parentPort!.close();
  // It goes on without its port.
  setInterval(() => {}, 1000);
});

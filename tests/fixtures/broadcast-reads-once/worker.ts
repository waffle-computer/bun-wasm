import { BroadcastChannel, parentPort } from "node:worker_threads";

const channel = new BroadcastChannel("once"), near = new BroadcastChannel("once");
let count = 100;
channel.onmessage = event => parentPort!.postMessage(`far: ${JSON.stringify((event as MessageEvent).data)}`);
parentPort!.on("message", () => {
  near.onmessage = null;
  near.postMessage({ get count() { return ++count; } });
});
parentPort!.postMessage("ready");

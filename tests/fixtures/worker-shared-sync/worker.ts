import { parentPort, workerData } from "node:worker_threads";

interface Call { id: number; command: string; args: string; sharedBuffer: SharedArrayBuffer }
const commands: Record<string, (text: string) => unknown> = {
  length: text => text.length,
  double: text => text + text,
  fail() { throw new Error("no"); },
};
function answer({ id, command, args }: Call) {
  try { return { id, resolve: commands[command]!(args) }; }
  catch (reject) { return { id, reject, properties: { detail: 7 } }; }
}
parentPort!.on("message", (message: Call) => {
  workerData.workerPort.postMessage(answer(message));
  const view = new Int32Array(message.sharedBuffer);
  Atomics.add(view, 0, 1);
  Atomics.notify(view, 0, Infinity);
});

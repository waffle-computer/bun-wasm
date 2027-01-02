import { type MessagePort, parentPort, receiveMessageOnPort } from "node:worker_threads";

interface Task { number: number; signal: Int32Array; result: Int32Array; port: MessagePort }

function run({ number, signal, result, port }: Task) {
  port.postMessage(number);
  Atomics.wait(signal, 0, 0);
  const answer: number = receiveMessageOnPort(port)?.message;
  result[1] = answer;
  parentPort!.postMessage(answer);
}
parentPort!.once("message", (tasks: Int32Array) => {
  parentPort!.postMessage("ready");
  // It never goes back to its event loop.
  for (let seen = 0; ;) {
    Atomics.wait(tasks, 0, seen);
    // Before it reads the messages. The other way round, a task that comes in between would count as seen.
    seen = Atomics.load(tasks, 0);
    for (let entry = receiveMessageOnPort(parentPort!); entry; entry = receiveMessageOnPort(parentPort!)) run(entry.message);
  }
});

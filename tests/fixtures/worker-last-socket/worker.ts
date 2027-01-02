import { workerData } from "node:worker_threads";

const EMPTY = 0;
const { port, sent }: { port: number; sent: Int32Array<SharedArrayBuffer> } = workerData;
const socket = await Bun.connect({
  hostname: "127.0.0.1", port,
  socket: { data(_socket, bytes) { console.log("received", bytes.toString()); } },
});
socket.unref();
setTimeout(() => {
  // Keep this callback on the stack until the reply is waiting for the next poll.
  socket.write("request");
  if (Atomics.wait(sent, 0, EMPTY, 60_000) === "timed-out") throw new Error("no reply");
  console.log("last timer fired");
}, 1);

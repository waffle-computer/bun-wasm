import { once } from "node:events";
import { Worker } from "node:worker_threads";

const sent = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
const server = Bun.listen({
  hostname: "127.0.0.1", port: 0,
  socket: {
    data(socket) {
      Atomics.store(sent, 0, socket.write("reply"));
      Atomics.notify(sent, 0);
    },
  },
});
try {
  const worker = new Worker(new URL("./worker.ts", import.meta.url), { workerData: { port: server.port, sent } });
  const [exit] = await once(worker, "exit");
  console.log("exit", exit);
} finally {
  server.stop(true);
}

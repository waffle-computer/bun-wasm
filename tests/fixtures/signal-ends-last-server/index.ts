// Ends itself after its last work is over, as many servers do.
import { createServer } from "node:net";
const server = createServer().listen(0);
process.on("SIGTERM", async () => {
  await null;
  server.unref();
  console.log("asked to end");
});
setTimeout(() => process.kill(process.pid, "SIGTERM"), 300);
process.on("exit", code => console.log("exit", code));

// A timer without a reference doesn't keep a program alive. While something else does, it comes due all the
// same, also when an earlier timer has gone and nothing happens any more.
import { createServer, type AddressInfo, type Server } from "node:net";

const EARLIER = 20;
const LATER = 40;
const LIMIT = 200;

async function portOf(server: Server): Promise<number> {
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  return (server.address() as AddressInfo).port;
}

const idle = createServer();
await portOf(idle);
await new Promise<void>(resolve => {
  setTimeout(() => console.log("the earlier timer"), EARLIER).unref();
  setTimeout(() => { console.log("the later timer"); resolve(); }, LATER).unref();
});
await new Promise<void>(resolve => {
  setTimeout(() => console.log("a timer before the signal"), EARLIER);
  AbortSignal.timeout(LATER).addEventListener("abort", () => { console.log("the signal"); resolve(); });
});
idle.close();

/** Its answer stops after three bytes. */
const silent = createServer(socket => {
  socket.on("error", () => {});
  socket.once("data", () => socket.write("HTTP/1.1 200 OK\r\ncontent-length: 1000\r\n\r\nabc"));
});
const address = `http://127.0.0.1:${await portOf(silent)}/`;

async function readToTheEnd(): Promise<void> {
  const { body } = await fetch(address, { signal: AbortSignal.timeout(LIMIT) });
  const reader = body!.getReader();
  await reader.read();
  setTimeout(() => {}, EARLIER);
  while (!(await reader.read()).done);
}
console.log("fetch", await readToTheEnd().then(() => "came to its end", ({ name }) => name));
process.exit(0);

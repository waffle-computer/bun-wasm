import { connect, type Socket } from "node:net";

const port = Number(await Bun.file("port").text());
const held: Socket[] = [];
function open(): Promise<string> {
  const { promise, resolve } = Promise.withResolvers<string>();
  const socket = connect(port, "127.0.0.1");
  held.push(socket);
  socket.once("connect", () => resolve("open"));
  socket.once("error", ({ code }: NodeJS.ErrnoException) => resolve(code!));
  return promise;
}
const request = () => fetch(`http://127.0.0.1:${port}`).then(answer => answer.text(), ({ code }) => code);

let last = "open";
while (last === "open") last = await open();
console.log("connections until", last);
console.log("a request without room:", await request());
const waiting = request();
setTimeout(() => { for (const socket of held) socket.destroy(); }, 200);
console.log("when the others go:", await waiting);

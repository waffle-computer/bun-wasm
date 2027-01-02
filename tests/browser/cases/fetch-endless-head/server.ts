// Sends a head for as long as somebody takes it: one with ever more lines, and one with a line that doesn't end.
import { createServer, type AddressInfo } from "node:net";

function serve(first: string, again: string): Promise<number> {
  const piece = again.repeat(1024);
  const server = createServer(socket => {
    const more = () => { while (!socket.destroyed && socket.write(piece)); };
    socket.on("error", () => {});
    socket.on("drain", more);
    socket.write(`HTTP/1.1 200 OK\r\n${first}`);
    more();
  });
  return new Promise(resolve => {
    server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port));
  });
}

const line = `x-a: ${"a".repeat(50)}\r\n`;
const ports = await Promise.all([serve("", line), serve("x-a: ", "a".repeat(50))]);
await Bun.write("ports", ports.join(" "));

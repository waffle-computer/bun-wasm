// Sends header lines for as long as somebody takes them.
import { createServer, type AddressInfo } from "node:net";

const lines = "x-a: aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\r\n".repeat(1024);
const server = createServer(socket => {
  const more = () => { while (!socket.destroyed && socket.write(lines)); };
  socket.on("error", () => {});
  socket.on("drain", more);
  socket.write("HTTP/1.1 200 OK\r\n");
  more();
});
server.listen(0, "127.0.0.1", () => void Bun.write("port", String((server.address() as AddressInfo).port)));

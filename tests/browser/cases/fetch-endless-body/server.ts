// Sends a body for as long as somebody takes it. At /silent it stops after the first bytes, and leaves the connection open.
import { createServer, type AddressInfo } from "node:net";

const KINDS: Record<string, { head: string; again: string }> = {
  "/open": { head: "\r\n", again: "a".repeat(64 * 1024) },
  "/chunked": { head: "transfer-encoding: chunked\r\n\r\n", again: `400\r\n${"a".repeat(1024)}\r\n`.repeat(64) },
  "/silent": { head: "content-length: 1000\r\n\r\nabc", again: "" },
};
const server = createServer(socket => {
  socket.on("error", () => {});
  socket.once("data", request => {
    const { head, again } = KINDS[String(request).split(" ")[1]!]!;
    const more = () => { while (!socket.destroyed && socket.write(again)); };
    socket.write(`HTTP/1.1 200 OK\r\n${head}`);
    if (!again) return;
    socket.on("drain", more);
    more();
  });
});
server.listen(0, "127.0.0.1", () => void Bun.write("port", String((server.address() as AddressInfo).port)));

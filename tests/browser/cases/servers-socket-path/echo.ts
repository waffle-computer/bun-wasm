import { writeFileSync } from "node:fs";
import { createServer } from "node:net";

const server = createServer(socket => {
  socket.on("data", data => socket.write(data.toString().toUpperCase()));
  socket.on("end", () => {
    socket.end("bye");
    server.close();
  });
});
server.listen("/s.sock", () => writeFileSync("up", "1"));

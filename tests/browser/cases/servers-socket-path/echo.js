const net = require("node:net");
const server = net.createServer(socket => {
  socket.on("data", data => socket.write(data.toString().toUpperCase()));
  socket.on("end", () => {
    socket.end("bye");
    server.close();
  });
});
server.listen("/s.sock", () => require("node:fs").writeFileSync("up", "1"));

import { connect, createServer } from "node:net";
const name = "\0bun-wasm-test.sock";
const server = createServer(socket => socket.on("data", data => socket.end(`heard ${data}`)));
server.on("error", error => console.log("server", (error as { code?: string }).code));
server.listen(name, () => {
  console.log("listens", JSON.stringify(server.address()));
  const socket = connect(name, () => socket.write("hello"));
  socket.on("error", error => { console.log("client", (error as { code?: string }).code); server.close(); });
  socket.on("data", data => console.log(String(data)));
  socket.on("close", () => server.close(() => {
    connect(name).on("error", error => console.log("later", (error as { code?: string }).code));
  }));
});

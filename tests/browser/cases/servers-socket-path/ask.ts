import { connect } from "node:net";

const socket = connect("/s.sock", () => socket.write("over a path"));
socket.once("data", data => {
  console.log(data.toString());
  socket.on("data", last => console.log(last.toString()));
  socket.end();
});
socket.on("close", () => console.log("closed"));

import assert from "node:assert/strict";

const messages: string[] = [];
const states: string[] = [];
const serverLog: string[] = [];
const serverClosed = Promise.withResolvers<void>();
const server = Bun.serve({
  hostname: "127.0.0.1", port: 0,
  fetch(request, server) {
    if (server.upgrade(request, { data: "typed peer" })) return;
    return new Response("not upgraded", { status: 400 });
  },
  websocket: {
    open(socket) {
      assert.equal(socket.data, "typed peer");
      assert.equal(socket.readyState, 1);
      socket.subscribe("fixture");
      assert.equal(socket.isSubscribed("fixture"), true);
    },
    message(socket, data) {
      serverLog.push(String(data));
      const sent = socket.cork(function(this: unknown, corked) {
        assert.equal(corked, socket);
        assert.equal(this, socket);
        return corked.send(data);
      });
      assert.equal(sent, data.length);
    },
    close(_socket, code, reason) {
      serverLog.push(`${code} ${reason}`);
      if (code === 4002) serverClosed.resolve();
    },
  },
});

// close() right after a Blob: the server still gets everything sent before it.
async function closeAfterBlob() {
  serverLog.length = 0;
  const socket = new WebSocket(`ws://127.0.0.1:${server.port}/closing`);
  const closed = new Promise<CloseEvent>((resolve, reject) => {
    socket.onerror = () => reject(new Error("closing socket failed"));
    socket.onclose = resolve;
  });
  socket.onopen = () => {
    socket.send(new Blob(["one"]));
    socket.send("two");
    socket.close(4002, "bye");
    assert.equal(socket.readyState, 2);
    socket.send("late");
  };
  const event = await closed;
  await serverClosed.promise;
  console.log("client closed:", event.code, event.reason, event.wasClean);
  console.log("server saw:", serverLog.join(", "));
}

try {
  const socket = new WebSocket(`ws://127.0.0.1:${server.port}/fixture`);
  assert.equal(socket.readyState, 0);
  assert.throws(() => socket.send("before open"));
  socket.binaryType = "arraybuffer";
  await new Promise<void>((resolve, reject) => {
    socket.onerror = () => reject(new Error("fixture socket failed"));
    socket.onopen = () => {
      states.push(`open:${socket.readyState}`);
      socket.send("text");
      socket.send(new Blob(["blob"]));
      socket.send(Uint8Array.of(0, 255));
    };
    socket.onmessage = ({ data }) => {
      messages.push(typeof data === "string" ? data : Array.from(new Uint8Array(data)).join(","));
      if (messages.length === 3) socket.close(1000, "fixture done");
    };
    socket.onclose = event => {
      assert.equal(event.code, 1000);
      assert.equal(event.reason, "fixture done");
      assert.equal(event.wasClean, true);
      states.push(`close:${socket.readyState}`);
      resolve();
    };
  });
  assert.deepEqual(messages, ["text", "98,108,111,98", "0,255"]);
  assert.deepEqual(states, ["open:1", "close:3"]);
  console.log("ordered text, Blob and bytes; open and clean close states");
  await closeAfterBlob();
} finally {
  await server.stop(true);
}

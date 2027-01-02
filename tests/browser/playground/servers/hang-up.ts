// Takes each connection and ends it without a word.
Bun.listen({ hostname: "localhost", port: 3000, socket: { open(socket) { socket.end(); }, data() {} } });

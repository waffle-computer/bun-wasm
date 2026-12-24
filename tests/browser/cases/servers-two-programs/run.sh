# A server in one program and its clients in another, over TCP.
bun server.js & while ! [ -s port ]; do sleep 0.02; done
bun client.js; wait $!; echo "status $?"
bun -e 'try { await fetch("http://127.0.0.1:9"); } catch (error) { console.log(error.code); }
require("node:net").connect(9, "127.0.0.1").on("error", error => console.log(error.code, error.syscall));'

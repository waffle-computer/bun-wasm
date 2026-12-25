# When the system has as many connections as it can have, a request waits for one of them to go, but not for ever.
bun server.ts & while ! [ -s port ]; do sleep 0.02; done
bun client.ts; kill $!; wait $!; echo "status $?"

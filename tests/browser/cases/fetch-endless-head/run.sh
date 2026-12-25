bun server.ts &
while ! [ -s ports ]; do sleep 0.02; done
bun client.ts
kill $!

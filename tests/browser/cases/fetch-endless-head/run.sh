bun server.ts &
while ! [ -s port ]; do sleep 0.02; done
bun client.ts
kill $!

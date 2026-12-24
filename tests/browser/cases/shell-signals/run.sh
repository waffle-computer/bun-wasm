# A signal reaches a program that sleeps in its event loop, one that computes, and one with no handler.
until_there() { while ! [ -s "$1" ]; do sleep 0.02; done; }
bun told.js > up & until_there up; kill $!; wait $!; echo "status $?"; cat up
bun -e 'require("fs").writeFileSync("busy", "up"); for (;;);' & until_there busy; kill $!; wait $!; echo "status $?"
bun -e 'console.log("up"); setInterval(() => {}, 1000)' > idle & until_there idle; kill -9 $!; wait $!; echo "status $?"
bun -e 'const child = Bun.spawn(["bun", "told.js"]); for await (const _ of child.stdout) { child.kill(); break; } console.log("child", await child.exited)'

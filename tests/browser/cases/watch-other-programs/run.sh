# What other programs do to files that Bun watches.
mkdir watched
bun watch.ts & while ! [ -s up ]; do sleep 0.02; done
echo one > watched/a; echo two >> watched/a; mv watched/a watched/b; rm watched/b; echo x > watched/last
wait $!; echo "status $?"
echo 1 > one.txt; rm up
bun -e 'const fs = require("node:fs"); const watcher = fs.watch("one.txt", () => { watcher.close(); console.log(fs.readFileSync("one.txt", "utf8").trim()); }); fs.writeFileSync("up", "1")' &
while ! [ -s up ]; do sleep 0.02; done
echo 2 >> one.txt; wait $!; echo "status $?"

# `bun install`, `bun add` and `bunx`, from a registry that another Bun is.
bun registry.ts & server=$!; while ! [ -s /up ]; do sleep 0.02; done
mkdir app; cd app
echo '{"name":"app","version":"1.0.0","dependencies":{"one":"^1.0.0"}}' > package.json
echo 'console.log(require("one"))' > index.js
printf '[install]\nregistry = "http://127.0.0.1:4873"\n' > bunfig.toml
bun install > log 2>&1; echo "status $?"; grep -c 'one@1.2.3' log; grep -o '2 packages installed' log
ls node_modules; bun index.js; ls bun.lock
bunx say-two; echo "status $?"
bun install --frozen-lockfile > log 2>&1; echo "status $?"
bun remove one > log 2>&1; echo "status $?"; bun index.js 2>&1 | grep -c 'Cannot find'
bun add two > log 2>&1; echo "status $?"; grep -o '"two": .*' package.json
bun add nothing > log 2>&1; echo "status $?"; grep -c 404 log
kill $server; wait $server; echo "status $?"

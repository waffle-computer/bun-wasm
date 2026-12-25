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
# A workspace, where a member and the command of a package are symbolic links.
mkdir -p /ws/packages/lib; cp bunfig.toml /ws; cd /ws
echo '{"name":"ws","workspaces":["packages/*"],"dependencies":{"lib":"workspace:*","two":"^2.0.0"}}' > package.json
echo '{"name":"lib","version":"1.0.0","main":"lib.js"}' > packages/lib/package.json
echo 'module.exports = "the member"' > packages/lib/lib.js; echo 'console.log(require("lib"))' > index.js
bun install > log 2>&1; echo "status $?"; for link in lib .bin/say-two; do ls -l node_modules/$link | sed "s/.* //"; done; bun index.js; bun run say-two
kill $server; wait $server; echo "status $?"

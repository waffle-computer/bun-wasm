# Projects that Linux and a page share. Up to `earlier`, every line is what Bun on Linux prints too.
here=$(pwd | sed 's,/$,,')
bun registry.ts & server=$!; while ! [ -s up ]; do sleep 0.02; done
export LC_ALL=C BUN_CONFIG_REGISTRY=http://127.0.0.1:4874 BUN_INSTALL_CACHE_DIR=$here/cache
ask() { bun -e 'process.stdout.write(await (await fetch(process.argv[1])).text())' "$BUN_CONFIG_REGISTRY/$1"; }
install() { bun "$@" > "$here/log" 2>&1; echo "bun $* → $?"; }
same() { if [ "$(cksum < "$1")" = "$(cksum < "$2")" ]; then echo "$1 is as before"; else echo "$1 has changed"; fi; }
runs() { for name in "$@"; do echo "$name $(bun -e "console.log(require('$name'))")"; done; }
project() { mkdir -p "$here/$1"; cd "$here/$1"; echo "$2" > package.json; echo "# $1"; }

app='{"name":"app","dependencies":{"esbuild":"^0.1.0","lightningcss":"^1.0.0","rolldown":"^1.0.0","next":"^16.0.0"}}'
project new "$app"
install install; runs esbuild lightningcss rolldown next; cat bun.lock

project cloned "$app"
cp "$here/linux.lock" bun.lock
install install --frozen-lockfile; same bun.lock "$here/linux.lock"; runs esbuild lightningcss rolldown next
rm -rf node_modules; install ci; same bun.lock "$here/linux.lock"; runs esbuild lightningcss rolldown next
install install; same bun.lock "$here/linux.lock"
# With all that's installed and none of what was cached.
ask requests > /dev/null; rm -rf "$here/cache"; install install; echo "requests: $(ask requests)"
# A version that came later is for those who ask for it.
ask newer; rm -rf node_modules/lightningcss "$here/cache"; install install; runs lightningcss
bun -e 'console.log(new Bun.Glob("**/napi-wasm/package.json").scanSync({ dot: true }).toArray().every(it => JSON.parse(require("fs").readFileSync(it)).version === "1.0.0"))'
install prune; tail -1 "$here/log" | sed 's/ [0-9]* installed.*(/ (/; s/ \[.*//'; runs esbuild lightningcss rolldown next
install add tool; runs tool; install remove lightningcss next; runs esbuild rolldown tool; cat bun.lock
ls node_modules/lightningcss node_modules/next node_modules/napi-wasm 2>&1 | grep -c 'No such file'
install prune; runs esbuild rolldown tool
install update --latest esbuild; runs esbuild tool; grep '"esbuild"' package.json bun.lock
echo '{"name":"app","dependencies":{"esbuild":"0.1.0"}}' > package.json
install install --frozen-lockfile; grep -o 'lockfile had changes.*' "$here/log"

project none '{"name":"none","dependencies":{"esbuild":"^0.1.0"}}'
install install --frozen-lockfile; ls; runs esbuild

for linker in hoisted isolated; do
  project "$linker" '{"name":"all","workspaces":["packages/*"],"dependencies":{"tool":"^1.0.0"}}'
  mkdir -p packages/one packages/two
  echo '{"name":"one","dependencies":{"esbuild":"^0.2.0","lightningcss":"^1.0.0"}}' > packages/one/package.json
  echo '{"name":"two","dependencies":{"esbuild":"^0.1.0","one":"workspace:*"}}' > packages/two/package.json
  install install --linker $linker; cp bun.lock ../saved.lock
  rm -rf node_modules packages/*/node_modules; install install --linker $linker --frozen-lockfile; same bun.lock ../saved.lock
  runs tool; cd packages/one; runs esbuild lightningcss; cd ../two; runs esbuild
  cd ../one; install remove lightningcss; ls node_modules/lightningcss 2>&1 | grep -c 'No such file'
  cd ../..; runs tool; cat bun.lock
done

project binary "$app"
printf '[install]\nsaveTextLockfile = false\n' > bunfig.toml
install install; ls; runs esbuild lightningcss rolldown next
cp bun.lockb ../saved.lockb; rm -rf node_modules; install install --frozen-lockfile; same bun.lockb ../saved.lockb; runs esbuild rolldown


project npm "$app"
cp "$here/npm-lock.json" package-lock.json
install install; runs esbuild lightningcss rolldown next; cat bun.lock

if [ "$(bun -p process.arch)" = wasm32 ]; then
  # An earlier page put the WebAssembly builds into the lockfile itself.
  project earlier '{"name":"app","dependencies":{"esbuild":"^0.1.0","lightningcss":"^1.0.0","rolldown":"^1.0.0"}}'
  cp "$here/page.lock" bun.lock
  install install --frozen-lockfile; install install; same bun.lock "$here/page.lock"; runs esbuild lightningcss rolldown
  # A lockfile says nothing about a WebAssembly build, but the last install does.
  project replaced '{"name":"replaced","dependencies":{"esbuild":"^0.1.0"}}'
  install install; ask other-bytes; rm -rf node_modules/esbuild "$here/cache"
  install add helper; grep -o 'other bytes for .*' "$here/log"; bun -e 'console.log(Object.keys(require("./package.json").dependencies))'
  rm -rf node_modules; install install; runs esbuild
fi
kill $server; wait $server 2> /dev/null; echo "registry → $?"

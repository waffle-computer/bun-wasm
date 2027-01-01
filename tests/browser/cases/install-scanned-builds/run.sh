# A security scanner sees the packages that an install in a page adds to those of `bun.lock`.
here=$(pwd | sed 's,/$,,')
bun registry.ts & server=$!; while ! [ -s up ]; do sleep 0.02; done
export LC_ALL=C BUN_CONFIG_REGISTRY=http://127.0.0.1:4874 BUN_INSTALL_CACHE_DIR=$here/cache
ask() { bun -e 'process.stdout.write(await (await fetch(process.argv[1])).text())' "$BUN_CONFIG_REGISTRY/$1"; }
# The numbers of two processes tell how many were started between them.
install() {
  rm -f scans; ask requests > /dev/null
  true & before=$!; bun "$@" > "$here/log" 2>&1; status=$?; true & after=$!; wait $before $after
  echo "bun $* → $status, processes: $((after - before - 1)), requests: $(ask requests)"
  cat scans 2> /dev/null; grep -E 'FATAL|WARNING|via|advisor|cancelled' "$here/log"
}
runs() { for name in "$@"; do echo "$name $(bun -e "console.log(require('$name/package.json').version, require('$name'))")"; done; }
project() { mkdir -p "$here/$1"; cd "$here/$1"; echo "$2" > package.json; echo "# $1"; }
scanned() { project "$1" "$2"; cp "$here/scanner.ts" .; printf '[install.security]\nscanner = "./scanner.ts"\n' > bunfig.toml; }
installed() { ls node_modules bun.lock 2>&1 | grep -v '^$'; }
fresh() { rm -rf "$here/cache" "$@"; }

for level in fatal warn; do
  scanned "$level" '{"name":"app","dependencies":{"helper":"1.0.0","lightningcss":"1.0.0"}}'
  fresh; LEVEL=$level ABOUT=lightningcss-wasm install install; installed
done
scanned below '{"name":"app","dependencies":{"lightningcss":"1.0.0"}}'
LEVEL=fatal ABOUT=napi-wasm install install; installed
# What `bun.lock` names is refused before anything is added.
scanned named '{"name":"app","dependencies":{"lightningcss":"1.0.0"}}'
LEVEL=fatal ABOUT=lightningcss install install; installed

scanned pass '{"name":"app","dependencies":{"lightningcss":"1.0.0"}}'
fresh; install install; runs lightningcss
# The install before has scanned the rest. `esbuild` brings in another build.
install add helper; install add esbuild@0.1.0; runs lightningcss esbuild helper
install install
scanned nothing-added '{"name":"app","dependencies":{"helper":"1.0.0"}}'
install install; runs helper

project without-scanner '{"name":"app","dependencies":{"lightningcss":"1.0.0"}}'
fresh; install install; runs lightningcss
kill $server; wait $server 2> /dev/null; echo "registry → $?"

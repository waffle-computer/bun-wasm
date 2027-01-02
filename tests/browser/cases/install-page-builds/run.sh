# What an install in a page adds to the packages of `bun.lock`, and what it must not change. Up to `overrides`, every line
# is what Bun on Linux prints too.
here=$(pwd | sed 's,/$,,')
bun registry.ts & server=$!; while ! [ -s up ]; do sleep 0.02; done
export LC_ALL=C BUN_CONFIG_REGISTRY=http://127.0.0.1:4874 BUN_INSTALL_CACHE_DIR=$here/cache
record=node_modules/.bun-wasm.lock
ask() { bun -e 'process.stdout.write(await (await fetch(process.argv[1])).text())' "$BUN_CONFIG_REGISTRY/$1"; }
install() { bun "$@" > "$here/log" 2>&1; echo "bun $* → $?"; }
same() { if [ "$(cksum < "$1")" = "$(cksum < "$2")" ]; then echo "$1 is as before"; else echo "$1 has changed"; fi; }
runs() { for name in "$@"; do echo "$name $(bun -e "console.log(require('$name/package.json').version, require('$name'))")"; done; }
project() { mkdir -p "$here/$1"; cd "$here/$1"; echo "$2" > package.json; echo "# $1"; }
version() { bun -e 'const [path] = new Bun.Glob(`**/${process.argv[1]}/package.json`).scanSync({ dot: true }); console.log(process.argv[1], JSON.parse(await Bun.file(path).text()).version)' "$1"; }
fresh() { rm -rf "$here/cache" "$@"; }

project processors '{"name":"app","dependencies":{"for-wasm32":"1.0.0","for-wasm32-and-x64":"1.0.0","for-wasm32-not-x64":"1.0.0","for-any-and-wasm32":"1.0.0","not-for-wasm32":"1.0.0"}}'
install install; cat bun.lock
fresh node_modules; cp bun.lock ../saved.lock; install ci; same bun.lock ../saved.lock

# No WebAssembly build of this version exists.
ask without-build
project production '{"name":"app","dependencies":{"helper":"1.0.0"},"devDependencies":{"esbuild":"0.3.0"}}'
install install --lockfile-only; fresh; install install --production; version helper; cat bun.lock
project filtered '{"name":"app","workspaces":["one","two"]}'
mkdir one two; echo '{"name":"one","dependencies":{"helper":"1.0.0"}}' > one/package.json; echo '{"name":"two","dependencies":{"esbuild":"0.3.0"}}' > two/package.json
install install --lockfile-only; fresh; install install --filter one; version helper
project optional '{"name":"app","dependencies":{"helper":"1.0.0"},"optionalDependencies":{"esbuild":"0.3.0"}}'
install install; version helper; cat bun.lock
echo '{"name":"app","dependencies":{"helper":"1.0.0"}}' > package.json; install install; cat bun.lock

# A rule of the project for `esbuild-wasm` isn't one for `esbuild`.
project override '{"name":"app","dependencies":{"esbuild":"0.1.0"},"overrides":{"esbuild-wasm":"0.2.0"}}'
install install; runs esbuild; cat bun.lock
project scoped '{"name":"app","dependencies":{"esbuild":"0.1.0"},"overrides":{"esbuild-wasm@0.1.0":"0.2.0"}}'
install install; runs esbuild
project aliased '{"name":"app","dependencies":{"esbuild":"0.1.0","esbuild-wasm":"npm:helper@1.0.0"}}'
install install; runs esbuild
for linker in hoisted isolated; do
  project "workspace-$linker" '{"name":"app","workspaces":["packages/*"],"dependencies":{"esbuild":"0.1.0"}}'
  mkdir -p packages/local; echo '{"name":"esbuild-wasm","version":"0.1.0"}' > packages/local/package.json; echo 'module.exports = "is a workspace";' > packages/local/index.js
  install install --linker $linker; runs esbuild
done

# What an install of a part leaves out is there after one of everything.
project production-first '{"name":"app","dependencies":{"esbuild":"0.1.0"},"devDependencies":{"for-wasm32-and-x64":"1.0.0"}}'
install install --lockfile-only; install install --production; runs esbuild; install install; runs esbuild for-wasm32-and-x64
for linker in hoisted isolated; do
  project "filter-first-$linker" '{"name":"app","workspaces":["one","two"]}'
  mkdir one two; echo '{"name":"one","dependencies":{"esbuild":"0.1.0"}}' > one/package.json; echo '{"name":"two","dependencies":{"for-wasm32-and-x64":"1.0.0"}}' > two/package.json
  install install --lockfile-only; install install --linker $linker --filter one; (cd one; runs esbuild)
  install install --linker $linker; (cd one; runs esbuild); (cd two; runs for-wasm32-and-x64)
done

# An optional package whose build needs something that can't be had.
project optional-below '{"name":"app","dependencies":{"helper":"1.0.0","esbuild":"0.1.0"},"optionalDependencies":{"lightningcss":"1.0.0"}}'
install install --lockfile-only; ask hide-napi-wasm; fresh; install ci; cp "$here/log" ../hidden.log; version helper; runs esbuild; ask hide-nothing
ask young-napi-wasm; fresh node_modules; install ci --minimum-release-age 86400; version helper; runs esbuild; cp "$here/log" ../young.log

# `prune` keeps what is in use, also after `node_modules` was copied without hidden files, or the lockfile changed.
for linker in hoisted isolated; do
  project "prune-$linker" '{"name":"app","dependencies":{"esbuild":"0.1.0","tool":"1.0.0","helper":"1.0.0"}}'
  install install --linker $linker; rm -f $record; install prune; runs esbuild tool
  echo '{"name":"app","dependencies":{"esbuild":"0.1.0","tool":"1.0.0"}}' > package.json; install install --lockfile-only; install prune; runs esbuild tool; ls node_modules/helper 2>&1 | grep -c 'No such file'
done
# A dry run names what the real one removes.
for linker in hoisted isolated; do
  project "dry-run-$linker" '{"name":"app","dependencies":{"esbuild":"0.1.0","for-wasm32-and-x64":"1.0.0"}}'
  install install --linker $linker; install prune --dry-run; grep '^- ' "$here/log"; install prune; grep '^- ' "$here/log"; runs esbuild for-wasm32-and-x64
done

# The project's own packages may change, if it says so.
project tarball '{"name":"app","dependencies":{"esbuild":"0.1.0","pkg":"http://127.0.0.1:4874/helper/-/helper-1.0.0.tgz"}}'
install install; ask new-helper; fresh node_modules/pkg; install install --force; bun -e 'console.log(require("pkg"))'; runs esbuild

if [ "$(bun -p process.arch)" = wasm32 ]; then
  cat ../hidden.log ../young.log | grep '^warn:.*left out'
  # No answer isn't a no.
  project no-answer '{"name":"app","dependencies":{"esbuild":"0.1.0","for-wasm32":"1.0.0"}}'
  install install --lockfile-only; ask hide-for-wasm32; fresh; install install; runs esbuild; ls node_modules
  ask hide-nothing; install install; runs esbuild for-wasm32

  # `prune` removes nothing if it can't know what is in use. That a package doesn't exist is an answer.
  for linker in hoisted isolated; do
    project "prune-build-$linker" '{"name":"app","dependencies":{"helper":"1.0.0"},"optionalDependencies":{"lightningcss":"1.0.0"}}'
    install install --linker $linker; rm -f $record; fresh; ask fail; BUN_CONFIG_HTTP_RETRY_COUNT=0 install prune; grep -o 'nothing is removed' "$here/log"; ask hide-nothing; runs lightningcss
    project "prune-wasm32-$linker" '{"name":"app","dependencies":{"for-wasm32":"1.0.0"}}'
    install install --linker $linker; rm -f $record; fresh; ask fail; BUN_CONFIG_HTTP_RETRY_COUNT=0 install prune; grep -o 'nothing is removed' "$here/log"; ask hide-nothing; runs for-wasm32
    ask hide-for-wasm32; install prune; grep '^- ' "$here/log"; ask hide-nothing
  done

  # A build stays at what was installed, also while it is left out.
  project pinned '{"name":"app","dependencies":{"helper":"1.0.0"},"devDependencies":{"lightningcss":"1.0.0"}}'
  install install; version napi-wasm; ask newer; fresh; ask requests > /dev/null
  install install --production; fresh node_modules/lightningcss node_modules/napi-wasm; install install; echo "requests: $(ask requests)"; version napi-wasm

  # A patch is for the files of the package that isn't there.
  project patched '{"name":"app","dependencies":{"esbuild":"0.1.0"},"patchedDependencies":{"esbuild@0.1.0":"esbuild.patch"}}'
  printf -- '--- a/index.js\n+++ b/index.js\n@@ -1 +1,2 @@\n module.exports = process.arch === "wasm32" ? "cannot run" : "runs";\n+module.exports += " patched";\n' > esbuild.patch
  install install; grep '^warn:' "$here/log"; runs esbuild; grep -A 2 patched bun.lock

  # Two branches of a project, with the `node_modules` of the first.
  project overrides '{"name":"app","dependencies":{"lightningcss":"1.0.0"},"overrides":{"napi-wasm":"1.0.0"}}'
  install install; version napi-wasm; mkdir ../other
  echo '{"name":"app","dependencies":{"lightningcss":"1.0.0"},"overrides":{"napi-wasm":"1.1.0"}}' > ../other/package.json
  (cd ../other; bun install --lockfile-only > "$here/log" 2>&1); cp ../other/package.json ../other/bun.lock .
  rm -rf node_modules/napi-wasm; install ci; version napi-wasm

  # Only a whole record of exactly this lockfile counts.
  project other-version '{"name":"app","dependencies":{"esbuild":"0.2.0"}}'; install install
  project damaged '{"name":"app","dependencies":{"esbuild":"0.1.0"}}'; install install; cp $record ../whole
  damage() { fresh node_modules/esbuild; echo "with $1"; install ci; runs esbuild; }
  (head -1 ../whole; tail -n +2 ../other-version/$record) > $record; damage "the rest of another record"
  (head -2 ../whole; tail -n +3 ../other-version/$record) > $record; damage "more of the rest"
  cp ../other-version/$record $record; damage "another record"
  head -c 400 ../whole > $record; damage "half a record"
  head -c 44 ../whole > $record; damage "its beginning"
  echo nonsense > $record; damage "no record"
  same $record ../whole
  mkdir $record.new; echo nonsense > $record; damage "no way to write one"

  # What pins the build when `bun.lock` doesn't name it.
  project digest '{"name":"app","dependencies":{"esbuild":"0.1.0"}}'
  install install; ask no-digest; fresh node_modules/esbuild
  install add helper; grep -o 'Integrity check failed.*' "$here/log"; install install --force; ls node_modules
  project without-digest '{"name":"app","dependencies":{"esbuild":"0.1.0"}}'
  install install; runs esbuild; fresh; install install; runs esbuild

  # A failed request doesn't remove a pin.
  project failed-request '{"name":"app","dependencies":{"helper":"1.0.0"},"optionalDependencies":{"lightningcss":"1.0.0"},"overrides":{"napi-wasm":"1.0.0"}}'
  install install; runs lightningcss; fresh; ask fail-napi-wasm; BUN_CONFIG_HTTP_RETRY_COUNT=0 install install; ask hide-nothing
  ask other-lightningcss-wasm; fresh node_modules/lightningcss; install install; grep -o 'Integrity check failed.*' "$here/log"; ls node_modules/lightningcss 2>&1 | grep -c 'No such file'

  # No request for what is known.
  project remove '{"name":"app","dependencies":{"lightningcss":"1.0.0","helper":"1.0.0","for-wasm32":"1.0.0"}}'
  install install; fresh; ask requests > /dev/null; install remove helper; echo "requests: $(ask requests)"; runs lightningcss for-wasm32
  cd ../processors; fresh; ls node_modules; ask requests > /dev/null; install install; echo "requests: $(ask requests)"

  # The build can't be had.
  project missing '{"name":"app","dependencies":{"esbuild":"0.3.0"}}'
  install install; grep '^error:' "$here/log"
  echo '{"name":"app","optionalDependencies":{"esbuild":"0.3.0"}}' > package.json; install install; grep '^warn:' "$here/log"; ls node_modules/esbuild 2>&1 | grep -c 'No such file'
fi
kill $server; wait $server 2> /dev/null; echo "registry → $?"

#!/usr/bin/env bash
# Builds a local kit (scripts/local-kit.ts) from commits that have no release:
#
#   KERNEL=COMMIT LIBRARY=COMMIT PROGRAMS=FOLDER scripts/build-kit.sh KIT [PART...]
#
# PART is one of runtime, sysroot, programs, guests and finish. Without a name all of them run, in this order.
# PROGRAMS has one folder for each family of programs, as build-recipes leaves it. PROGRAMS_FROM is the commit it was built from.
# REPOSITORIES is where the commits of the kernel and the C library are fetched from, WORK keeps clones and objects between builds.
# The guests are built from this checkout, so it has to be committed.
set -euo pipefail
root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
kit=${1:?usage: scripts/build-kit.sh KIT [PART...]}
shift
parts=("$@")
if (( ${#parts[@]} == 0 )); then parts=(runtime sysroot programs guests finish); fi
github=https://github.com/waffle-computer
repositories=${REPOSITORIES:-$github}
work=${WORK:?WORK is the folder for clones and objects}
mkdir -p "$work"
# Cargo, CMake and WebKit record paths, so every kit is built at the same place and moved when it is whole.
stage=$work/kit
target=wasm32-wasip1
mkdir -p "$stage"

checkout() {
  local name=$1 commit=$2 folder=$work/$1
  if [[ ! -e "$folder/.git" ]]; then
    git init -q "$folder"
    # The kernel looks at this address to tell its own repository from an unpacked archive.
    git -C "$folder" remote add origin "$github/$name.git"
  fi
  git -C "$folder" cat-file -e "$commit^{commit}" 2>/dev/null || git -C "$folder" fetch -q "$repositories/$name" "$commit"
  git -C "$folder" checkout -q --force --detach "$commit"
}

build_runtime() {
  checkout kernel "${KERNEL:?KERNEL is a commit of the kernel}"
  local source=$work/kernel
  rm -rf "$source/packages/waffle/.build/pack" "$stage/runtime"
  (cd "$source" && bun install --frozen-lockfile && bun run prepare:package && bun run pack)
  mkdir "$stage/runtime"
  tar -xzf "$source"/packages/waffle/.build/pack/*.tgz -C "$stage/runtime" --strip-components=1
}

build_sysroot() {
  checkout wasi-libc "${LIBRARY:?LIBRARY is a commit of the C library}"
  local built=$work/library/$LIBRARY
  if [[ ! -e "$built/$target" ]]; then
    mkdir -p "$built"
    (source "$root/env.sh" && WASI_LIBC_SCRATCH_ROOT=$TMPDIR bash "$work/wasi-libc/scripts/build-waffle-sysroot.sh" --target "$target" --sysroot "$built/$target.new")
    mv "$built/$target.new" "$built/$target"
  fi
  rm -rf "$stage/sysroot"
  (source "$root/env.sh" && WAFFLE_DEV_SYSROOT=$built bun "$root/scripts/build-wasi-sysroot.ts")
}

build_programs() {
  rm -rf "$stage/programs"
  bun "$root/scripts/base-programs.ts" "$stage/programs" "${PROGRAMS:?PROGRAMS is the folder with a build of the programs}"
}

build_guests() {
  "$root/scripts/sync-bun.sh"
  export YARR_BUILD_DIR=$work/yarr
  "$root/scripts/build-yarr.sh"
  local guest file
  for guest in browser pm tools; do "$root/scripts/build-bun-$guest.sh"; done
  rm -rf "$stage/guests"
  mkdir "$stage/guests"
  for guest in browser pm tools; do
    for file in wasm wasm.build.json prepared.json; do cp "$root/dist/bun-$guest.$file" "$stage/guests/"; done
  done
}

finish() {
  [[ ! -e "$kit" ]] || { echo "error: $kit exists; choose another name" >&2; exit 1; }
  mkdir -p "$(dirname "$kit")"
  cp -r "$stage" "$kit.new"
  mv "$kit.new" "$kit"
  bun "$root/scripts/kit-manifest.ts" write "$kit" "kernel=${KERNEL:?}" "wasi-libc=${LIBRARY:?}" \
    "programs=${PROGRAMS_FROM:?PROGRAMS_FROM names what the programs were built from}" \
    "bun-wasm=$(git -C "$root" rev-parse HEAD)" "bun=$(git -C "$root/vendor/bun" rev-parse HEAD)"
}

export BUN_WASM_KIT=$stage
unset BUN_WASM_SYSROOT
for part in "${parts[@]}"; do
  SECONDS=0
  case $part in
    runtime) build_runtime ;;
    sysroot) build_sysroot ;;
    programs) build_programs ;;
    guests) build_guests ;;
    finish) finish ;;
    *) echo "error: no part is named $part" >&2; exit 2 ;;
  esac
  echo "$part: $SECONDS s"
done

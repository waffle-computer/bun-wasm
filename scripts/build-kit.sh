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
revisions=$work/revisions
target=wasm32-wasip1
mkdir -p "$stage" "$revisions"

checkout() {
  local name=$1 commit=$2 folder=$work/$1
  [[ -e "$folder/.git" ]] || git init -q "$folder"
  # The kernel looks at this address to tell its own repository from an unpacked archive.
  git -C "$folder" config remote.origin.url "$github/$name.git"
  git -C "$folder" cat-file -e "$commit^{commit}" 2>/dev/null || git -C "$folder" fetch -q "$repositories/$name" "$commit"
  git -C "$folder" checkout -q --force --detach "$commit"
}

# A part may be older than the next call of this script, so each notes what it was built from.
built_from() { printf '%s\n' "$2" > "$revisions/$1"; }

build_runtime() {
  checkout kernel "${KERNEL:?KERNEL is a commit of the kernel}"
  local source=$work/kernel
  rm -rf "$source/packages/waffle/.build/pack" "$stage/runtime" "$revisions/kernel"
  (cd "$source" && bun install --frozen-lockfile && bun run prepare:package && bun run pack)
  mkdir "$stage/runtime"
  tar -xzf "$source"/packages/waffle/.build/pack/*.tgz -C "$stage/runtime" --strip-components=1
  built_from kernel "$KERNEL"
}

build_sysroot() {
  checkout wasi-libc "${LIBRARY:?LIBRARY is a commit of the C library}"
  local built=$work/library/$LIBRARY
  if [[ ! -e "$built/$target" ]]; then
    mkdir -p "$built"
    (source "$root/env.sh" && WASI_LIBC_SCRATCH_ROOT=$TMPDIR bash "$work/wasi-libc/scripts/build-waffle-sysroot.sh" --target "$target" --sysroot "$built/$target.new")
    mv "$built/$target.new" "$built/$target"
  fi
  rm -rf "$stage/sysroot" "$revisions/wasi-libc"
  (source "$root/env.sh" && WAFFLE_DEV_SYSROOT=$built bun "$root/scripts/build-wasi-sysroot.ts")
  built_from wasi-libc "$LIBRARY"
}

build_programs() {
  rm -rf "$stage/programs" "$revisions/programs"
  bun "$root/scripts/base-programs.ts" "$stage/programs" "${PROGRAMS:?PROGRAMS is the folder with a build of the programs}"
  built_from programs "${PROGRAMS_FROM:?PROGRAMS_FROM names what the programs were built from}"
}

build_guests() {
  # Cargo, cc and CMake see where the C library is, but not that its files have changed. So each one is linked from a place
  # of its own, which the first of these scripts makes from the kit's.
  local receipt
  receipt=$(sha256sum "$stage/sysroot/bun-wasm-sysroot.json")
  export BUN_WASM_SYSROOT=$work/sysroots/${receipt:0:16}
  export BUN_WASM_GUEST_OUT=$stage/guests
  rm -rf "$stage/guests"
  "$root/scripts/sync-bun.sh"
  export YARR_BUILD_DIR=$work/yarr
  "$root/scripts/build-yarr.sh"
  local guest
  for guest in browser pm tools; do "$root/scripts/build-bun-$guest.sh"; done
}

finish() {
  [[ ! -e "$kit" ]] || { echo "error: $kit exists; choose another name" >&2; exit 1; }
  mkdir -p "$(dirname "$kit")"
  local name sources=()
  for name in kernel wasi-libc programs; do sources+=("$name=$(<"$revisions/$name")"); done
  rm -rf "$kit.new"
  cp -r "$stage" "$kit.new"
  rm -f "$kit.new"/guests/*.named.wasm
  bun "$root/scripts/kit-manifest.ts" write "$kit.new" "$(basename "$kit")" "${sources[@]}"
  mv "$kit.new" "$kit"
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

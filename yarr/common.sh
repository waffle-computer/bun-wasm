# Sourced by the yarr/*.sh scripts: paths and the memory cage.
set -euo pipefail
YARR_SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$YARR_SRC/.." && pwd)"
# shellcheck source=/dev/null
source "$REPO/env.sh"
YARR_BUILD_DIR="${YARR_BUILD_DIR:-/work/tmp/bun-wasm-yarr}"
WEBKIT_DIR="$YARR_BUILD_DIR/webkit"
ICU_DIR="$YARR_BUILD_DIR/icu"
ICU_PREFIX="$ICU_DIR/prefix"
YARR_OBJ="$YARR_BUILD_DIR/build/yarr"
YARR_CONFIG_DIR="$YARR_BUILD_DIR/inputs"
YARR_TOOLCHAIN_FILE="$YARR_CONFIG_DIR/wasi.cmake"
JOBS="${JOBS:-6}"
# The commit Bun pins (oven-sh/bun scripts/build/deps/webkit.ts) and its ICU (icu/source.json there).
WEBKIT_COMMIT=3d3257150c40a1aabdc5f8b48d5b33d0413674cb
ICU_VERSION=78.3
ICU_SHA256=3a2e7a47604ba702f345878308e6fefeca612ee895cf4a5f222e7955fabfe0c0
# Every compile step runs in a memory cage: this machine also runs production services.
# CAGE= disables it (e.g. on a build box).
CAGE="${CAGE-systemd-run --user --scope -q -p MemoryMax=5G -p CPUWeight=20 nice -n 10}"
mkdir -p "$YARR_BUILD_DIR"

YARR_INPUTS_STAMP="$YARR_BUILD_DIR/build/yarr/.bunwasm-inputs"
YARR_ARTIFACTS=("$YARR_OBJ"/lib/lib{WTF,bmalloc}.a "$ICU_PREFIX"/lib/libicu{uc,i18n,data}.a "$YARR_OBJ/CMakeCache.txt" "$YARR_OBJ/compile_commands.json" "$YARR_OBJ/cmakeconfig.h")
YARR_ARTIFACTS+=("$YARR_OBJ"/JavaScriptCore/DerivedSources/yarr/{YarrCanonicalizeUnicode.cpp,UnicodePatternTables.h,RegExpJitTables.h})
YARR_HEADERS=("$YARR_OBJ"/JavaScriptCore/PrivateHeaders/JavaScriptCore/{GCLogging,JSCWebPreferenceOptions,JSExportMacros,OSCheck,Options,YarrInterpreter}.h)
YARR_ARTIFACTS+=("${YARR_HEADERS[@]}")

yarr_source_hashes() (
  cd "$YARR_SRC" || return 1
  find . -type f \
    ! -name README.md \
    -print0 | sort -z | while IFS= read -r -d '' file; do
    sha256sum "$file" || exit 1
  done
)

yarr_inputs_hash() {
  local variable compiler file
  local -a command
  {
    printf 'format=3\n'
    printf 'WEBKIT_COMMIT=%s\n' "$WEBKIT_COMMIT"
    printf 'ICU_VERSION=%s\n' "$ICU_VERSION"
    printf 'ICU_SHA256=%s\n' "$ICU_SHA256"
    # Fingerprint the effective build environment, not unrelated workstation
    # scratch/cache policy or comments in the shell file that establishes it.
    for variable in WASI_SDK_PATH BUN_WASM_SYSROOT CC CXX AR RANLIB CFLAGS CXXFLAGS CPPFLAGS LDFLAGS \
      CPATH C_INCLUDE_PATH CPLUS_INCLUDE_PATH LIBRARY_PATH LD LD_LIBRARY_PATH SDKROOT PKG_CONFIG_PATH; do
      printf '%s=%s\n' "$variable" "${!variable-}"
    done
    for compiler in "${CC:-cc}" "${CXX:-c++}"; do
      read -r -a command <<< "$compiler"
      command -v "${command[0]}" || return 1
      "${command[@]}" --version || return 1
    done
    printf 'scripts/build-yarr.sh='
    sha256sum "$REPO/scripts/build-yarr.sh" | cut -d' ' -f1 || return 1
    printf 'embedded/wasi.cmake='
    sha256sum "$YARR_TOOLCHAIN_FILE" | cut -d' ' -f1 || return 1
    yarr_source_hashes || return 1
    printf 'patched-sysroot/receipt\n'
    cat "$BUN_WASM_SYSROOT/bun-wasm-sysroot.json" || return 1
    printf 'wasi-sdk/VERSION\n'
    cat "$WASI_SDK_PATH/VERSION" || return 1
    printf 'clang: '
    "$WASI_SDK_PATH/bin/clang" --version | head -1 || return 1
    printf 'clang++: '
    "$WASI_SDK_PATH/bin/clang++" --version | head -1 || return 1
    printf 'cmake: '
    cmake --version | head -1 || return 1
    printf 'ninja: '
    ninja --version || return 1
  } | sha256sum | cut -d' ' -f1
}

copy_yarr_config_inputs() {
  mkdir -p "$YARR_CONFIG_DIR"
  # Preserve the timestamp of an identical file: every object depends on it.
  if ! cmp -s "$REPO/scripts/wasi.cmake" "$YARR_TOOLCHAIN_FILE"; then
    cp "$REPO/scripts/wasi.cmake" "$YARR_TOOLCHAIN_FILE"
  fi
}

# Read-only: the prebuild and its WebKit repository are never written. The patched index,
# any new objects and the worktree comparison's index refresh all live in a private
# scratch directory; the original objects are read through alternates and nothing is
# fetched, so a missing object fails instead of downloading.
check_yarr_webkit_tree() (
  [[ "$(git -C "$WEBKIT_DIR" rev-parse HEAD)" == "$WEBKIT_COMMIT" ]] || return 1
  [[ -z "$(git -C "$WEBKIT_DIR" ls-files --others --exclude-standard)" ]] || return 1
  local scratch expected git_dir common_dir
  scratch=$(mktemp -d "${TMPDIR:-/tmp}/bun-wasm-webkit-check-XXXXXX") || return 1
  trap 'rm -rf -- "$scratch"' EXIT
  git_dir=$(git -C "$WEBKIT_DIR" rev-parse --path-format=absolute --git-dir) || return 1
  common_dir=$(git -C "$WEBKIT_DIR" rev-parse --path-format=absolute --git-common-dir) || return 1
  mkdir "$scratch/objects" || return 1
  # Git uses this timestamp as its racy-clean cutoff, not just as file metadata.
  cp --preserve=timestamps -- "$git_dir/index" "$scratch/worktree-index" || return 1
  export GIT_OBJECT_DIRECTORY="$scratch/objects" GIT_ALTERNATE_OBJECT_DIRECTORIES="$common_dir/objects" GIT_NO_LAZY_FETCH=1 GIT_OPTIONAL_LOCKS=0
  GIT_INDEX_FILE="$scratch/index" git -C "$WEBKIT_DIR" read-tree HEAD || return 1
  GIT_INDEX_FILE="$scratch/index" git -C "$WEBKIT_DIR" apply --cached "$YARR_SRC/webkit-wasi.patch" || return 1
  # --missing-ok gives the same tree id without checking that every blob exists: in this
  # blobless clone that check fetched all of WebKit (~1.8 GB) into .git, which CI then shipped.
  expected=$(GIT_INDEX_FILE="$scratch/index" git -C "$WEBKIT_DIR" write-tree --missing-ok) || return 1
  GIT_INDEX_FILE="$scratch/worktree-index" git -C "$WEBKIT_DIR" diff --quiet "$expected" --
)

write_yarr_inputs_stamp() {
  mkdir -p "$(dirname "$YARR_INPUTS_STAMP")"
  sha256sum "${YARR_ARTIFACTS[@]}" > "$YARR_BUILD_DIR/.bunwasm-artifacts" || return 1
  check_yarr_webkit_tree || return 1
  yarr_inputs_hash > "$YARR_INPUTS_STAMP"
}

check_yarr_inputs_stamp() {
  local expected actual
  expected="$(yarr_inputs_hash)" || return 1
  actual="$(cat "$YARR_INPUTS_STAMP" 2>/dev/null || true)"
  if [[ "$actual" != "$expected" ]]; then
    echo "error: the YARR prebuild at $YARR_BUILD_DIR was built from different YARR inputs; rebuild with YARR_BUILD_DIR=$YARR_BUILD_DIR scripts/build-yarr.sh (or point YARR_BUILD_DIR at a fresh directory)." >&2
    return 1
  fi
  local file
  for file in "${YARR_ARTIFACTS[@]}"; do
    if [[ ! -s "$file" ]]; then
      echo "error: incomplete YARR prebuild: $file" >&2
      return 1
    fi
  done
  sha256sum "${YARR_ARTIFACTS[@]}" | cmp -s "$YARR_BUILD_DIR/.bunwasm-artifacts" - || return 1
  check_yarr_webkit_tree || return 1
  bash "$REPO/scripts/check-wasi-cmake-cache.sh" "$YARR_OBJ" "$YARR_TOOLCHAIN_FILE"
}

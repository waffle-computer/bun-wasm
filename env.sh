# Source me: toolchain environment for bun-wasm (everything lives on /work).
export RUSTUP_HOME=${RUSTUP_HOME:-/work/cache/rustup}
export CARGO_HOME=${CARGO_HOME:-/work/cache/cargo}
export WASM_TOOLS=${WASM_TOOLS:-/work/cache/wasm-tools}
export WASI_SDK_PATH=${WASI_SDK_PATH:-$WASM_TOOLS/wasi-sdk-35}
_bunwasm_root=${BASH_SOURCE[0]%/*}
if [ "$_bunwasm_root" = "${BASH_SOURCE[0]}" ]; then _bunwasm_root=.; fi
_bunwasm_root=$(cd -- "${_bunwasm_root:-/}" && pwd)
# The guests link Waffle's C library, never the one of the SDK or of Rust. The default path is keyed by
# the pin of the library, so a new Waffle pin selects (or builds) its own sysroot; the receipt still
# rejects another SDK at that path. The sysroot of a local kit (BUN_WASM_KIT) is keyed by its content and
# copied there, because Cargo, cc and CMake see where the library is, but not that its files have changed.
# Bash builtins only: callers may source this with a minimal PATH.
if [ -z "${BUN_WASM_SYSROOT:-}" ] && [ -n "${BUN_WASM_KIT:-}" ]; then
  _bunwasm_receipt=
  if [ -r "$BUN_WASM_KIT/sysroot/bun-wasm-sysroot.json" ]; then
    _bunwasm_receipt=$(<"$BUN_WASM_KIT/sysroot/bun-wasm-sysroot.json")
  fi
  _bunwasm_files='"filesSha256": *"([0-9a-f]{16})[0-9a-f]{48}"'
  if [[ $_bunwasm_receipt =~ $_bunwasm_files ]]; then
    export BUN_WASM_SYSROOT=$WASM_TOOLS/bun-wasm-sysroot-local-${BASH_REMATCH[1]}
  else
    export BUN_WASM_SYSROOT=$BUN_WASM_KIT/sysroot
  fi
  unset _bunwasm_receipt _bunwasm_files
fi
if [ -z "${BUN_WASM_SYSROOT:-}" ]; then
  _bunwasm_pins=
  if [ -r "$_bunwasm_root/scripts/waffle-release-inputs.json" ]; then
    _bunwasm_pins=$(<"$_bunwasm_root/scripts/waffle-release-inputs.json")
  fi
  _bunwasm_library='"scripts/wasi-libc\.json": *"([0-9a-f]{12})[0-9a-f]{52}"'
  if [[ $_bunwasm_pins =~ $_bunwasm_library ]]; then
    export BUN_WASM_SYSROOT=$WASM_TOOLS/bun-wasm-sysroot-${BASH_REMATCH[1]}
  else
    echo "env.sh: scripts/waffle-release-inputs.json must pin the manifest of Waffle's C library; set BUN_WASM_SYSROOT to choose a sysroot" >&2
    unset _bunwasm_root _bunwasm_pins _bunwasm_library
    return 1
  fi
fi
export PATH=$WASM_TOOLS/cmake/bin:$WASM_TOOLS/ninja:$CARGO_HOME/bin:$WASM_TOOLS/wasmtime:$WASM_TOOLS/binaryen/bin:$WASM_TOOLS/wasm-tools-bin:$WASI_SDK_PATH/bin:$PATH
# Each checkout keeps its own stable artifacts and Cargo lock.
export CARGO_TARGET_DIR=${CARGO_TARGET_DIR:-$_bunwasm_root/target}
# Where the guests go. A kit is built elsewhere, so that dist keeps what may be published.
# shellcheck disable=SC2034
guest_output=${BUN_WASM_GUEST_OUT:-$_bunwasm_root/dist}
unset _bunwasm_root _bunwasm_pins _bunwasm_library
# This workstation's scratch policy belongs in its environment, not in consumers.
export TMPDIR=${TMPDIR:-/work/tmp}
export CC_wasm32_wasip1=$WASI_SDK_PATH/bin/clang
export CXX_wasm32_wasip1=$WASI_SDK_PATH/bin/clang++
export AR_wasm32_wasip1=$WASI_SDK_PATH/bin/llvm-ar
export CFLAGS_wasm32_wasip1="--sysroot=$BUN_WASM_SYSROOT"
export CXXFLAGS_wasm32_wasip1="--sysroot=$BUN_WASM_SYSROOT"
# Reuse this host's installed browser cache without downloading. Other hosts keep
# Playwright's native cache; every explicit override (including empty or 0) wins.
if [ "${PLAYWRIGHT_BROWSERS_PATH+x}" != x ] && [ -d /work/cache/ms-playwright ]; then
  export PLAYWRIGHT_BROWSERS_PATH=/work/cache/ms-playwright
fi
# What `wasm-opt` does to every guest. Without the last flag it merges each function that has one
# caller into that caller, and single functions of more than 100,000 bytes come out. JavaScriptCore
# never optimizes those, and Waffle refuses to prepare a program that would get one.
# shellcheck disable=SC2034
guest_optimize=(-O2 -g --strip-dwarf --enable-bulk-memory --enable-nontrapping-float-to-int
  --enable-sign-ext --enable-mutable-globals --one-caller-inline-max-function-size=2000)
# Bun denies warnings workspace-wide; wasi cfg gaps leave unused items behind.
# Waffle has processes, sockets and file locks in objects of their own, which a program names to get them.
_bunwasm_lib=$BUN_WASM_SYSROOT/lib/wasm32-wasip1
export CARGO_TARGET_WASM32_WASIP1_RUSTFLAGS="--cap-lints=warn -C link-self-contained=no -L native=$_bunwasm_lib -Zpre-link-arg=$_bunwasm_lib/waffle-process.o -Zpre-link-arg=$_bunwasm_lib/waffle-sockets.o -Zpre-link-arg=$_bunwasm_lib/waffle-locks.o"
unset _bunwasm_lib

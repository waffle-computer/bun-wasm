#!/usr/bin/env bash
set -euo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
source "$root/yarr/common.sh"
cd "$root"
bun "$root/scripts/build-wasi-sysroot.ts"
check_yarr_inputs_stamp
export CARGO_TARGET_DIR="${TOOLS_CARGO_TARGET_DIR:-${CARGO_TARGET_DIR}-tools}"
guest_environment=$(bun "$root/scripts/guest-build-receipt.ts" environment)
eval "$guest_environment"
guest_inputs=$(mktemp "${TMPDIR}/bun-wasm-guest-inputs-XXXXXX")
trap 'rm -f -- "$guest_inputs"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
bun "$root/scripts/guest-build-receipt.ts" inputs tools > "$guest_inputs"
"$GUEST_CARGO" build --locked -j "${JOBS:-12}" --release --target wasm32-wasip1 -p bunwasm-tools
mkdir -p "$guest_output"
# -g keeps the name section in the unshipped bun-tools.named.wasm, for profilers; the shipped
# bun-tools.wasm drops it (about 3 MB raw; scripts/wasm-name-sections.ts).
bun "$root/scripts/optimize-tools.ts" "$CARGO_TARGET_DIR/wasm32-wasip1/release/bun-tools.wasm" \
  "$guest_output/bun-tools.named.wasm" "$CARGO_TARGET_DIR/tools-optimized" -- "${guest_optimize[@]}"
bun "$root/scripts/wasm-name-sections.ts" strip "$guest_output/bun-tools.named.wasm" "$guest_output/bun-tools.wasm"
bun "$root/scripts/prepare-guest.ts" "$guest_output/bun-tools.wasm"
bun "$root/scripts/guest-build-receipt.ts" write "$guest_output/bun-tools.wasm" "$guest_inputs"
printf '%s/bun-tools.wasm: %s bytes, named copy %s bytes\n' "$guest_output" \
  "$(stat -c %s "$guest_output/bun-tools.wasm")" "$(stat -c %s "$guest_output/bun-tools.named.wasm")"

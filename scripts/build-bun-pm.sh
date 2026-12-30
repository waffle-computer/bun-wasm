#!/usr/bin/env bash
set -euo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
source "$root/env.sh"
cd "$root"
bun "$root/scripts/build-wasi-sysroot.ts"
export CARGO_TARGET_DIR="${PM_CARGO_TARGET_DIR:-${CARGO_TARGET_DIR}-pm}"
guest_environment=$(bun "$root/scripts/guest-build-receipt.ts" environment)
eval "$guest_environment"
guest_inputs=$(mktemp "${TMPDIR}/bun-wasm-guest-inputs-XXXXXX")
trap 'rm -f -- "$guest_inputs"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
bun "$root/scripts/guest-build-receipt.ts" inputs pm > "$guest_inputs"
"$GUEST_CARGO" build --locked -j "${JOBS:-12}" --release --target wasm32-wasip1 -p bunwasm-pm
mkdir -p "$guest_output"
bun "$root/scripts/optimize-tools.ts" "$CARGO_TARGET_DIR/wasm32-wasip1/release/bun-pm.wasm" \
  "$guest_output/bun-pm.named.wasm" "$CARGO_TARGET_DIR/pm-optimized" -- "${guest_optimize[@]}"
bun "$root/scripts/wasm-name-sections.ts" strip "$guest_output/bun-pm.named.wasm" "$guest_output/bun-pm.wasm"
bun "$root/scripts/prepare-guest.ts" "$guest_output/bun-pm.wasm"
bun "$root/scripts/guest-build-receipt.ts" write "$guest_output/bun-pm.wasm" "$guest_inputs"
printf '%s/bun-pm.wasm: %s bytes, named copy %s bytes\n' "$guest_output" \
  "$(stat -c %s "$guest_output/bun-pm.wasm")" "$(stat -c %s "$guest_output/bun-pm.named.wasm")"

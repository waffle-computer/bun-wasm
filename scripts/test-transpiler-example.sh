#!/usr/bin/env bash
set -euo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
source "$root/env.sh"
for tool in bun cargo node mktemp diff rm; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    echo "transpiler example requires '$tool' on PATH" >&2
    exit 127
  fi
done
if [[ "${1:-}" == --check-tools ]]; then exit 0; fi
bun "$root/scripts/build-wasi-sysroot.ts"
cd "$root"
scratch="$(mktemp -d "${RUNNER_TEMP:-$TMPDIR}/bun-wasm-transpiler-example-XXXXXX")"
trap 'rm -rf "$scratch"' EXIT
trap 'exit 130' INT TERM
cargo build -j "${JOBS:-8}" --release --target wasm32-wasip1 -p bunwasm-transpiler --examples
example="$CARGO_TARGET_DIR/wasm32-wasip1/release/examples/transpile.wasm"
node scripts/transpiler-example.ts "$example" "$scratch"
node "$scratch/output.js" > "$scratch/output.txt"
printf '42\n' > "$scratch/expected.txt"
diff -u "$scratch/expected.txt" "$scratch/output.txt"
# The browser engine's async-context hooks (vendor patch 0008), printed exactly.
hooks="$root/tests/transpiler-hooks"
diff -u "$hooks/expected.mjs" "$scratch/hooks.mjs"
node --check "$scratch/hooks.mjs"
echo 'transpiler examples: compile, generated code, source map and await hooks pass'

#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/../yarr/common.sh"
bun "$REPO/scripts/build-wasi-sysroot.ts"
"$YARR_SRC/fetch-webkit.sh"
"$YARR_SRC/build-icu.sh"
rm -f "$YARR_INPUTS_STAMP"
"$YARR_SRC/configure.sh"
"$YARR_SRC/build.sh"
write_yarr_inputs_stamp

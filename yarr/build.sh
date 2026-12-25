#!/usr/bin/env bash
# Build the support libraries and the generated files included by Yarr.
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"
bash "$REPO/scripts/check-wasi-cmake-cache.sh" "$YARR_OBJ" "$YARR_TOOLCHAIN_FILE"
$CAGE ninja -C "$YARR_OBJ" -j"$JOBS" WTF WTF_CopyHeaders bmalloc JavaScriptCore/DerivedSources/JSCWebPreferenceOptions.h

# WebKit gives every private header an order-only dependency on the VM's bytecode
# generators. Run only the pinned build's own commands for these standalone outputs.
mkdir -p "$YARR_OBJ/JavaScriptCore/DerivedSources/yarr" "$YARR_OBJ/JavaScriptCore/PrivateHeaders/JavaScriptCore"
ninja -C "$YARR_OBJ" -t commands -s \
  JavaScriptCore/DerivedSources/yarr/{YarrCanonicalizeUnicode.cpp,UnicodePatternTables.h,RegExpJitTables.h} \
  "${YARR_HEADERS[@]#"$YARR_OBJ/"}" | $CAGE bash -euo pipefail

#!/usr/bin/env bash
# Build the support libraries and the generated files included by Yarr.
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"
bash "$REPO/scripts/check-wasi-cmake-cache.sh" "$YARR_OBJ" "$YARR_TOOLCHAIN_FILE"
$CAGE ninja -C "$YARR_OBJ" -j"$JOBS" WTF bmalloc \
  JavaScriptCore/DerivedSources/yarr/{YarrCanonicalizeUnicode.cpp,UnicodePatternTables.h,RegExpJitTables.h} \
  JavaScriptCore/PrivateHeaders/JavaScriptCore/{GCLogging,JSCWebPreferenceOptions,JSExportMacros,OSCheck,Options,YarrInterpreter}.h

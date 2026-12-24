#!/bin/sh
# Runs a suite of this folder in a kernel checkout: `run.sh SUITE ENGINE [case …]`, started in its `packages/waffle`.
# It adds the suites to that checkout, so give it a copy.
set -e
here=$(dirname "$(readlink -f "$0")")
for file in "$here"/*.suite.ts; do
  name=$(basename "$file" .suite.ts)
  cp "$file" "tests/kernel/suites/bun-$name.ts"
  grep -q "suites/bun-$name.ts" tests/kernel/runner/suites.ts || sed -i \
    -e "s#^import cPrograms from#import bun_$name from \"../suites/bun-$name.ts\"\n&#" \
    -e "s#^  programs,\$#  programs,\n  \"bun-$name\": bun_$name,#" tests/kernel/runner/suites.ts
done
suite=$1 engine=$2
shift 2
exec bun tests/kernel/run.ts "bun-$suite" "$engine" new "$@"

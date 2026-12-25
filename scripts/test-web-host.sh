#!/usr/bin/env bash
# The page side: installs what it needs, then its types and its tests that need no browser.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
case "${1:-}" in --setup|--unit) ;; *) echo "usage: $0 --setup|--unit" >&2; exit 2 ;; esac

for package in . web sandbox; do (cd "$package" && bun "$OLDPWD/scripts/ci-install.ts" --frozen-lockfile --ignore-scripts); done
[[ "$1" != --setup ]] || exit 0

checks=()
web/node_modules/.bin/tsc -p crates/bunwasm-runtime/tsconfig.json & checks+=($!)
(cd web && bun run check) & checks+=($!)
(cd sandbox && bun run check) & checks+=($!)
status=0
for check in "${checks[@]}"; do wait "$check" || status=1; done
[[ "$status" == 0 ]]
bun scripts/test-checks.ts web
bun web/scripts/run-unit-tests.ts

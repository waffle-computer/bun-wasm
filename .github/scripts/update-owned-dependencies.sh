#!/usr/bin/env bash
set -euo pipefail

files=(package.json web/package.json sandbox/package.json)
runtime=$(npm view --registry=https://registry.npmjs.org/ @waffle-os/runtime dist-tags.latest)
[[ "$runtime" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "error: invalid npm version for @waffle-os/runtime: ${runtime}" >&2; exit 1; }
for file in "${files[@]}"; do
  sed -E -i \
    -e "s|(\"@waffle-os/runtime\": \")[0-9]+\.[0-9]+\.[0-9]+\"|\1${runtime}\"|g" \
    -e "s|(\"waffle\": \"npm:@waffle-os/runtime@)[0-9]+\.[0-9]+\.[0-9]+\"|\1${runtime}\"|g" \
    "$file"
done

bash .github/scripts/update-waffle-records.sh

bun scripts/ci-update-lock.ts .
bun scripts/ci-update-lock.ts web
bun scripts/ci-update-lock.ts sandbox

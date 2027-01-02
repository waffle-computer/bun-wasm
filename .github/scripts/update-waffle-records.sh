#!/usr/bin/env bash
set -euo pipefail

scratch=$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/waffle-records-XXXXXX")
record_stage=
cleanup() {
  if [[ -n "$record_stage" ]]; then rm -f -- "$record_stage"; fi
  rm -rf -- "$scratch"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP
record=scripts/waffle-release-inputs.json
name=@waffle-os/runtime
registry=https://registry.npmjs.org
host_interface=$(jq -er '.waffleHostInterface | select(type == "number" and . > 0 and . == floor and . <= 9007199254740991)' package.json)
version=$(jq -er --arg name "$name" '.devDependencies[$name]' package.json)
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "Expected an exact npm version for $name" >&2; exit 1; }
if ! jq -e --arg pin "npm:$name@$version" '.devDependencies.waffle == $pin' package.json > /dev/null; then
  echo 'Runtime alias must match the exact npm runtime pin' >&2
  exit 1
fi

tag="refs/tags/$name@$version"
url="$registry/$name/-/runtime-$version.tgz"
curl -fsSL --max-time 120 "$registry/@waffle-os%2fruntime/$version" -o "$scratch/npm.json"
tags=$(git ls-remote https://github.com/waffle-computer/kernel.git "$tag" "$tag^{}")
revision=$(awk -v tag="$tag" '$2 == tag { plain = $1 } $2 == tag "^{}" { peeled = $1 } END { print (peeled ? peeled : plain) }' <<< "$tags")
[[ "$revision" =~ ^[0-9a-f]{40}$ ]] || { echo "Missing source tag for $name@$version" >&2; exit 1; }
if ! integrity=$(jq -er --arg name "$name" --arg version "$version" --arg revision "$revision" --arg url "$url" '
  select(.name == $name and .version == $version and .gitHead == $revision and .dist.tarball == $url)
  | .dist.integrity | select(test("^sha512-[A-Za-z0-9+/]+==$"))
' "$scratch/npm.json"); then
  echo "Registry metadata does not match the release tag for $name@$version" >&2
  exit 1
fi
curl -fsSL --max-time 120 "$url" -o "$scratch/runtime.tgz"
if [[ "$(openssl dgst -sha512 -binary "$scratch/runtime.tgz" | openssl base64 -A)" != "${integrity#sha512-}" ]]; then
  echo "Registry integrity mismatch for $name@$version" >&2
  exit 1
fi

# npm writes the package's manifest anew, so the one of the tagged source is no copy of it. Both have to name this release.
check_manifest() {
  if ! jq -e --argjson expected "$host_interface" '.waffleHostInterface == $expected' "$1" > /dev/null; then
    echo "$2 host interface does not match the consumer" >&2
    return 1
  fi
  if ! jq -e --arg name "$name" --arg version "$version" '.name == $name and .version == $version' "$1" > /dev/null; then
    echo "$2 name or version is not $name@$version" >&2
    return 1
  fi
}
source_url=https://raw.githubusercontent.com/waffle-computer/kernel/${revision}/packages/waffle
tar -xOf "$scratch/runtime.tgz" package/package.json > "$scratch/package.json"
check_manifest "$scratch/package.json" Runtime
curl -fsSL --max-time 120 "$source_url/package.json" -o "$scratch/source-package.json"
check_manifest "$scratch/source-package.json" 'Runtime source'
jq -n --arg url "$url" --arg version "$version" --arg revision "$revision" \
  --arg sha256 "$(sha256sum "$scratch/runtime.tgz" | cut -d ' ' -f1)" \
  --argjson bytes "$(wc -c < "$scratch/runtime.tgz")" --argjson interface "$host_interface" \
  --arg manifestHash "$(sha256sum "$scratch/package.json" | cut -d ' ' -f1)" \
  '{hostInterface: $interface, url: $url, sha256: $sha256, bytes: $bytes, version: $version, sourceCommit: $revision,
    packageManifestSha256: $manifestHash, files: {}}' > "$scratch/record.json"
# What installs the C library, and the pin of that library.
for file in scripts/build-wasi-libc.sh scripts/wasi-libc.json; do
  curl -fsSL --max-time 120 "$source_url/$file" -o "$scratch/source"
  tar -xOf "$scratch/runtime.tgz" "package/$file" > "$scratch/packaged"
  if ! cmp -s "$scratch/source" "$scratch/packaged"; then
    echo "Runtime archive differs from its tagged source: $file" >&2
    exit 1
  fi
  jq --arg path "$file" --arg hash "$(sha256sum "$scratch/packaged" | cut -d ' ' -f1)" \
    '.files[$path] = $hash' "$scratch/record.json" > "$scratch/next.json"
  mv "$scratch/next.json" "$scratch/record.json"
done

# Stage beside the record so the final rename stays on its filesystem.
record_stage=$(mktemp "${record}.stage.XXXXXX")
chmod --reference="$record" "$record_stage"
cat "$scratch/record.json" > "$record_stage"
mv -fT -- "$record_stage" "$record"
record_stage=

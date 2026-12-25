# 004. Keep guest wasm outside the package, immutable and hash-verified

Status: accepted
Date: 2026-10-18

## Context

The `bun-wasm` package is a Git dependency that a page installs with Bun's `prepare` script. A guest is 9 to 43 MB. Static hosts cap file sizes (Cloudflare Workers assets cap at 25 MiB, and `bun-jsc.wasm` is 43 MB raw). A guest must also match the host package's source revision, because the host and the guest share an ABI and a stale guest broke `fs.readv` once.

## Decision

The package ships no `.wasm` file. The kernel downloads a published program from an immutable, hash-addressed object store when somebody first starts it. Its decompressed byte count and SHA-256 are checked against the descriptor in `src/published-programs.generated.ts` before it is compiled. A publication takes the files of a CI run on `main` that tested them in Chromium, Firefox and WebKit, never builds them again, and writes the descriptor only after reading the public addresses back. A page can give a function that answers with the bytes instead, for example to work offline.

## Alternatives considered

- **Bundle the wasm in the package.** It bloats every install and every Git checkout, and it cannot hold the 43 MB JSC guest on a static host.
- **A mutable `bun.wasm.gz` URL on the site.** It breaks silently when the host package and the guest drift apart. An old mutable URL is the failure this decision removes.
- **Trust the download.** A truncated or substituted guest would compile. The loader stops streaming once the body exceeds the declared size plus a 64 KiB allowance.

## Consequences

Every consumer fetches Bun on first use, about 13 MB before compression. A release needs a full CI run and an upload. Only the programs for the browser's own engine are published. See [The package](../browser-package.md) and [Publish Bun's programs](../program-publishing.md).

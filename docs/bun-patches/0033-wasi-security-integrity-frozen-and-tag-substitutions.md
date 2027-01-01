## Patch 0033: WASI credential sanitization, strict integrity verification, frozen lockfile enforcement, and resolved dist-tag substitutions

Class **WASI port** and **Upstream bug fix**. Applies to `vendor/bun` on branch `wasm` on top of Bun revision `a7733435cf40429e3b35c36072769df2052b80f1`, exported as `patches/bun/0033-wasm-sanitize-credentials-enforce-integrity-frozen-l.patch`.

### Local changes

- `vendor/bun/src/options_types/schema.rs`: under `#[cfg(target_os = "wasi")]`, `NpmRegistry::from_url` strips URL userinfo instead of promoting it into registry credentials, matching the documented credential policy in `docs/install.md`.
- `vendor/bun/src/install/npm.rs`: under `#[cfg(target_os = "wasi")]`, `Scope::build` rejects query-bearing or embedded-auth registry URLs with clear diagnostics before making requests, and `PackageManifest::parse` passes scope secrets to `wasi_platform::adapt_packument_json` so unsafe metadata responses fail before caching or lockfile serialization.
  The adapter (`crates/bunwasm-pm/src/platform_manifest.rs`) strips tarball URL userinfo and leaves out releases whose tarball URL has a query, fragment or embedded npm authentication, or whose installed dependency groups (`dependencies`, `optionalDependencies`, `peerDependencies`) carry query-, fragment- or credential-bearing URLs. `devDependencies` URLs may carry a Git commit fragment (7 to 64 hex digits), since upstream never installs them from registry metadata. Any other fragment, query or credential there still removes the release, because `bun pm view` prints it. Changing which releases the adapter keeps bumps the WASI manifest cache generation ([0038](0038-wasi-manifest-cache-generation.md)).
- `vendor/bun/src/install/migration.rs`, `vendor/bun/src/install/migration/npm_lock.rs`, `vendor/bun/src/install/yarn_berry.rs`, and `vendor/bun/src/install/lockfile/bun.lock.rs`: under `#[cfg(target_os = "wasi")]`, non-empty malformed or unsupported integrity strings reject with an integrity error (never echoing the supplied string) instead of degrading to `Integrity::default()`, and every migrated lockfile runs `sanitize_and_validate_migrated_urls` in `finish_migration` (plus early checks in `npm_lock.rs` and `yarn_berry.rs`) to strip HTTP(S) transport userinfo and reject query/fragment/embedded-auth URLs or credential-bearing resolution/dependency links before `bun.lock` is written.
- `vendor/bun/src/install/PackageManager/install_with_manager.rs`: an unreadable hash in a loaded lockfile ends the install.
- The patch file also adds a refusal of `--frozen-lockfile` without a lockfile and an exchange of packages while they are resolved. [0044](0044-page-lockfile.md) removes both. Addresses with a password in an existing `bun.lock` are now cleaned in the copy that is installed from, and the file stays as it is.

### Why

- Preserves all security guarantees documented in `docs/install.md` and `docs/lockfile-migration.md` and exercised by `tests/install/security.ts` and `tests/install/migration-review.ts`: no URL userinfo or echoed secrets in `bun.lock`, metadata caches, diagnostics, or request headers; no silent acceptance of malformed/unsupported integrity hashes.

## Classification

| Patch or source | Class | Change |
| --- | --- | --- |
| `patches/bun/0033-wasm-sanitize-credentials-enforce-integrity-frozen-l.patch` (`schema.rs`, `npm.rs`, `wasi_platform.rs`, `migration.rs`, `yarn_berry.rs`) | WASI port | Enforce WASI credential sanitization across installs and migrations, and metadata secret filtering. |
| `patches/bun/0033-wasm-sanitize-credentials-enforce-integrity-frozen-l.patch` (`npm_lock.rs`, `bun.lock.rs`, `install_with_manager.rs`) | Upstream bug fix | Reject malformed/unsupported integrity digests. |

[Ledger scope and pinned revisions](scope.md).

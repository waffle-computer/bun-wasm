# Installing npm packages

`bun install` (`bun i`, or `bun ci` for a frozen lockfile), `bun add` (`bun a`), `bun remove` (`bun rm`, `bun r`,
`bun uninstall`), `bun update`, `bun x`, `bun pm`, `bun why`, `bun outdated`, `bun link`, `bun unlink`, `bun patch`,
`bun dedupe` and `bun prune` are in `bun-pm.wasm`, which compiles upstream Bun's package manager
(`vendor/bun/src/install`) to `wasm32-wasip1`. `bun-browser.wasm` has no installer code: Bun starts `bun-pm` as a
program of its own when such a command runs. Packages come through the page's `fetch`, or from a server in the same
system through a socket.

```sh
bun install
bun add react react-dom
bun add -D --exact typescript@5.9.3
bun remove typescript
bun update react
bun update react --latest
bun x prettier@3.6.2 --version
bun pm ls
```

Set `BUN_CONFIG_REGISTRY`, `NPM_CONFIG_REGISTRY` or `npm_config_registry`, `--registry`, `.npmrc`, or
`bunfig.toml` to use a different registry:

```toml
[install]
registry = "https://registry.npmjs.org"
```

The installer fetches npm packuments, resolves versions and workspaces with upstream `bun_install` and `bun_semver`,
verifies SHA-512 integrity (SHA-1 for older registry records), and extracts tarballs with Rust `flate2` and `tar`
through upstream `bun_libarchive`'s path normalization and deferred-symlink checks. Both hoisted and isolated linkers
are supported. Platform selection uses the guest's advertised `linux` OS and `wasm32` architecture and substitutes
official WASM companion packages (such as `esbuild-wasm`, `@rollup/wasm-node`, and `@next/swc-wasm-nodejs`) when
applicable. Matching upstream Bun, required dependencies whose `os`/`cpu` metadata excludes `linux`/`wasm32` produce
an `unsupported platform` warning and are skipped without failing the install.

New lockfiles use Bun's text `bun.lock` format. Existing locked resolutions and integrity hashes are reused, including
when a dist-tag changes. `--frozen-lockfile` and `bun ci` reject missing or out-of-date lockfiles (including native
lockfiles that require WASM platform reconciliation) before installation or writes. `--production` omits dev
dependencies and preserves the full lockfile.

Tarballs and packuments are cached in `$BUN_INSTALL_CACHE_DIR`, or
`$HOME/.bun/install/cache` (`node_modules/.bun-cache` when `HOME` is absent).
`BUN_WASM_INSTALL_CACHE=off` redirects the installer's cache to an ephemeral temporary directory that is cleaned up on
exit (including error exits), so no cache files persist in the workspace filesystem while extraction still works
normally. A page can set it to keep the archives out of the visitor's saved files.
`bun x` still keeps its isolated installations under the cache directory's `bunx` folder, as native Bun keeps its own;
they are installed tools, not downloads.
In the browser the page's `fetch` gets the packages, so the browser's own HTTP cache holds them too.
`BUN_CONFIG_HTTP_IDLE_TIMEOUT` sets the download idle timeout in seconds, with a default of 300.

Root lifecycle scripts and scripts on packages listed in `trustedDependencies` run through the system's `/bin/sh`.
Untrusted dependency install scripts are blocked by default
and report `Blocked N postinstalls`. Pass `--ignore-scripts` to skip all lifecycle scripts (including root scripts),
for example in a system without a shell. `bun patch <pkg>` prepares an unlinked package copy
and `bun install` applies existing `patchedDependencies`, while `bun patch --commit` and `bun patch-commit` (like
`git+` dependencies) require a guest `git` executable on `PATH`, which the base system doesn't have. Workspace members, catalogs, root overrides, and npm aliases follow upstream Bun's installer semantics.

## Remote tarball dependencies

A dependency or root string override can name an HTTP or HTTPS tarball directly:

```json
{
  "dependencies": { "tool": "https://packages.example/releases/opaque.tgz" },
  "overrides": { "transitive-tool": "https://packages.example/releases/another.tgz" }
}
```

The archive's package.json supplies the version and dependency graph, and the
dependency key determines its installed name in `node_modules` (matching native
Bun). Filenames do not determine package identity or version. The same safe
extraction and platform checks apply as for registry packages.
URL queries, fragments and embedded credentials are unsupported.

The first resolution, including `--lockfile-only`, downloads the archive and
records its observed SHA-512 digest in the ordinary bun.lock integrity slot.
There is no expected digest before that first resolution. Compare the generated
integrity with the publisher's expected value before committing the lockfile.
Matching upstream Bun, later installs reuse already-extracted packages from the
cache on warm cache hits and verify the locked digest whenever an archive is
downloaded (including cold-cache installs, `BUN_WASM_INSTALL_CACHE=off`, and
`--frozen-lockfile` without a warm cache). Non-frozen `bun install --force` and
`bun update` re-download direct remote tarball URL dependencies and re-pin their
digest in `bun.lock` with a warning when the bytes change, while cached registry
packages and transitive overrides reuse their extracted cache until the cache is
cleared. Changing a URL records a new source and reinstalls it even when its name and version stay the same. Frozen
installs reject lock changes before installation or writes.

Matching upstream Bun, resolution and download failures on required URL
dependencies and overrides fail the install without publishing `bun.lock`, while
failures on optional dependency edges (including optional edges overridden to a
URL) warn, skip the optional package, and continue. A URL override does not
change an outer package's loader, platform fallback order, or an engine's
WebAssembly capabilities.

## Workspaces and commands

Workspace members and package bins are symbolic links, as in Bun. If a filesystem refuses a package-bin link with
ENOTSUP or EPERM, the installer names the package and the bin in a warning, goes on and writes its lockfile. Other
errors end the install.

The installer discovers `workspaces` arrays and object-form `packages` patterns,
along with `catalog:` and `catalog:<name>` definitions from `workspaces.catalog`/
`workspaces.catalogs`, top-level `catalog`/`catalogs`, and `pnpm-workspace.yaml`.
Matching upstream Bun, `.yarnrc.yml` catalogs are read only during `yarn.lock`
migration (projects with standalone `.yarnrc.yml` catalogs and no `yarn.lock`
should move those entries into root `package.json` under `workspaces.catalog`/
`workspaces.catalogs` or migrate with `yarn.lock`), and `bun update` persists
changed `pnpm-workspace.yaml` catalogs into root `package.json` under
`workspaces.catalog` and `workspaces.catalogs` without modifying
`pnpm-workspace.yaml` (`package.json` takes precedence over external YAML
catalogs on subsequent installs).
Members are linked into `node_modules`. Local `link:` and directory `file:`
dependencies resolve relative to the declaring manifest. Running `bun add` from
a member updates its manifest and the root lockfile.

Declared `bin` entries and `directories.bin` files get links under
`node_modules/.bin`. When an entry is absent, `bun run <bin>` resolves installed
package manifests, including scoped packages. `bun run dev` resolves a package script and executes its
JavaScript or TypeScript binary in the selected engine. Quoted arguments,
environment assignments and extra command arguments are supported.

`bun update` refreshes selected dependencies within their declared ranges.
`--latest` selects the latest tag. `bun x` and the `bunx` executable alias prefer an installed
binary for an unversioned request, reading the installed package manifest when
its bin link is absent, then use an isolated cache installation.
They leave the project's manifest and lockfile unchanged. Concurrent installs
publish complete cache directories through an atomic rename.

Without `bun.lock`, the installer imports npm, pnpm, Yarn classic or Berry locks
before resolving dependencies. `bun pm migrate` writes a converted lock without
extracting packages. Both paths use the same canonical writer and retain workspace
pins. See [migration behavior and native validation](lockfile-migration.md), including
what it refuses.

## Tests

Unit tests in `crates/bunwasm-pm` cover platform substitutions, Wasm binding promotion, archive extraction and the
command line: `cargo test --locked --offline -p bunwasm-pm`. `tests/browser/cases/install-packages`
adds, lists, reinstalls and removes packages in a page, against a registry that it starts itself, and the cases of
`tests/browser/sandbox/` install real projects from npm.

## WebAssembly distributions

On wasm32-wasip1, the installer selects official WebAssembly distributions at
exactly the version selected for the requested dependency:

| Requested package | Official distribution |
| --- | --- |
| `rollup` 4.x | `@rollup/wasm-node` |
| `esbuild` | `esbuild-wasm` |

This policy applies to root and transitive dependencies. Projects keep their
existing dependency names and imports. Each distribution installs at the
requested package path, such as `node_modules/esbuild`.
The distribution's original package name, files, tarball integrity, and version remain intact.
The lockfile records the actual distribution identity under that path. Frozen
reinstalls use that identity. Rollup versions before 4 keep their original
JavaScript distribution. A missing same-version wasm distribution fails install.

The browser compiles and runs their WebAssembly itself. `esbuild-wasm` starts its service as a child process: its Node
API spawns `node`, which is Bun here, and that process runs `esbuild.wasm`. Parent and child talk over pipes and share the
file system.

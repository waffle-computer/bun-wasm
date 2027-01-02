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
are supported. Platform selection uses the guest's advertised `linux` OS and `wasm32` architecture. A package whose
program can't run in a page is installed as its official WebAssembly build
([WebAssembly distributions](#webassembly-distributions)). Matching upstream Bun, required dependencies whose `os`/`cpu` metadata excludes `linux`/`wasm32` produce
an `unsupported platform` warning and are skipped without failing the install.

New lockfiles use Bun's text `bun.lock` format. Existing locked resolutions and integrity hashes are reused, including
when a dist-tag changes. `--frozen-lockfile` and `bun ci` reject an out-of-date lockfile before installation or writes,
and like Bun on Linux they install a project that has none, without writing one. `--production` omits dev
dependencies and preserves the full lockfile. A lockfile means the same here and on Linux
([one lockfile for all computers](#one-lockfile-for-all-computers)).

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

Unit tests in `crates/bunwasm-pm` cover the table of WebAssembly builds, archive extraction and the
command line: `cargo test --locked --offline -p bunwasm-pm`. `tests/browser/cases/install-packages`
adds, lists, reinstalls and removes packages in a page, against a registry that it starts itself.
`tests/browser/cases/install-shared-lock` does so with lockfiles from Linux, and `install-page-builds` with what a page
adds to them. Up to `# earlier` and `# overrides`, their output is what Bun on Linux prints for the same script.
`install-scanned-builds` has a security scanner that refuses only what a page adds. The cases of `tests/browser/sandbox/` install real projects from npm.

## WebAssembly distributions

Some packages come as a program for each kind of processor, and none of those runs in a page. For the packages below the
installer puts the official WebAssembly build into `node_modules`:

| Package | What a page gets |
| --- | --- |
| `esbuild` | `esbuild-wasm`, in the folder `esbuild` |
| `lightningcss` | `lightningcss-wasm`, in the folder `lightningcss` |
| `rollup` 4.x | `@rollup/wasm-node`, in the folder `rollup` |
| `next` 15 and 16 | also `@next/swc-wasm-nodejs` |
| `rolldown`, `oxc-parser`, `oxc-transform` | also `@<name>/binding-wasm32-wasi`, for the versions that don't list it |

A build comes from the npm registry and has exactly the version of the package that it stands for. Its files are
unchanged. This holds for dependencies of dependencies too. Projects keep their names and imports. Rollup before version 4
is JavaScript and stays as it is. With `--cpu` for another processor nothing is exchanged. The table is in
`crates/bunwasm-pm/src/platform_manifest.rs`.

- **The project's `overrides`, catalogs, aliases and workspaces don't apply to a build**, because the project didn't ask
  for it. A rule for `esbuild-wasm` is not a rule for `esbuild`. What a build needs in turn is a dependency like others:
  `overrides` for `napi-wasm`, which `lightningcss-wasm` needs, apply. Workspaces don't stand in for it.
- **Only what is installed gets one.** `--production`, `--omit` and `--filter` leave out the builds of the packages that
  they leave out.
- **If the registry doesn't have it**, or something that it needs, the install fails and names both packages. An optional
  dependency is left out with a warning. Another version is never taken.
- **A patch for a package that is exchanged isn't applied**, because the build has other files. The installer warns and
  names the patch. `patchedDependencies` stays in the lockfile, and Linux applies the patch.

A package with `wasm32` in its `cpu` field needs no entry in this table: `@rolldown/binding-wasm32-wasi` and its like are
installed because they fit.

The browser compiles and runs their WebAssembly itself. `esbuild-wasm` starts its service as a child process: its Node
API spawns `node`, which is Bun here, and that process runs `esbuild.wasm`. Parent and child talk over pipes and share the
file system.

## One lockfile for all computers

`bun.lock` is a file of the project. The people who work on it use Linux, macOS or a page, so a page reads and writes it
as Bun on Linux does:

- The lockfile names `esbuild`, not `esbuild-wasm`, and all the packages for other processors. An install in a page
  leaves a lockfile alone that it can use, and otherwise writes what Bun on Linux would write.
- `--frozen-lockfile` and `bun ci` refuse what they refuse on Linux: a `package.json` that the lockfile doesn't fit. An
  install can still fail later, as every install can, if a WebAssembly build can't be had.
- Versions are the locked ones.

The WebAssembly builds are an addition for this computer. After resolving, and after the check of a frozen lockfile, the
installer makes a copy of the lockfile in memory, exchanges the packages of the table above there, and installs from the
copy. The lockfile itself is what it compares and saves.

### What pins a WebAssembly build

A lockfile from Linux has no digest for a package that it doesn't name:

- **Named in the lockfile**, like `@rolldown/binding-wasm32-wasi`, which `rolldown` lists: the lockfile has its version and
  its digest, and those of what it needs.
- **Not named**, like `esbuild-wasm`: its version is the locked version of `esbuild`. The first install takes the SHA-512
  digest that the registry has for that version and checks the archive against it. A package for which the registry names
  no digest isn't pinned, and every install asks for it again. What it needs in turn resolves within its range.
  `minimumReleaseAge` applies to those, and not to the WebAssembly build itself, whose version the lockfile has decided. If
  no version of `napi-wasm` is old enough, the install fails, also a frozen one, or leaves an optional `lightningcss` out.

The copy is made anew for every install, always in the same way. What `bun.lock` doesn't have for it is kept in
`node_modules/.bun-wasm.lock`, as npm keeps `node_modules/.package-lock.json`: the packages that the installer has added,
each with its version, digest and list of dependencies, and the registry's answers about `wasm32` (below).

- With it the next install asks no registry for versions, not even with an empty cache. Two things are resolved again each
  time: what the project has `overrides` for, and peer dependencies of an added package.
- An added package stays at its version and digest as long as `bun.lock` has the package that it is there for, also while
  `--production`, `--omit` or `--filter` leave that one out, or a request fails. Other bytes for the same version fail the
  integrity check, also if the registry no longer names a digest.
- `bun.lock` decides. A package that it names is never taken from the record.
- A record that is damaged or missing is not used. Then the registry is asked and trusted again, as for a new clone. A
  record that can't be written has the same effect on the next install.

A new clone of a project has no `node_modules` and so trusts the registry once, as `bun add` does. To rule that out too,
name the build in `package.json`: `"esbuild": "npm:esbuild-wasm@0.28.2"`. Then `bun.lock` has its digest, and other computers
use the WebAssembly build as well.

`bun prune` and the removal of packages after `bun remove` and `bun update` go by the copy, and so keep the
WebAssembly builds that are in use. If the record doesn't have them, `bun prune` asks the registry too.
If that gives no answer, `bun prune` fails and removes nothing.

A security scanner (`install.security.scanner` in `bunfig.toml`) sees the packages of `bun.lock`, as on Linux, and then
runs again for the ones that the installer has added. If it refuses one of those, nothing is installed.

### Packages for `wasm32`

Bun on Linux doesn't know `wasm32` and ignores it in a `cpu` list. It records `["wasm32"]` as `"none"`, like a list with
only `riscv64`, and `["wasm32", "x64"]` as `"x64"`. A page writes the same. What it installs is another question, and the
registry's own list answers it. A package that was just resolved has that list. For one from a lockfile the installer
asks the registry, once, and keeps the answer in the record. It asks for

- packages recorded as `"none"`, and
- packages for other processors that a dependency needs which isn't optional.

An optional package recorded as `"x64"` is not asked for: a project has dozens of those, and hardly any lists `wasm32`
too. Such a package is installed when it is resolved, and left out after a new clone.

An earlier version of the installer wrote `esbuild-wasm` into `bun.lock` itself. Such a lockfile installs as before, and
is left as it is. Delete it and run `bun install` to get one for all computers.

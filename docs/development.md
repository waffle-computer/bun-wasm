# Development

How to build bun-wasm from source, run its tests, and change it. To use bun-wasm without building it, read [Getting started](getting-started.md).

## What you need

The native build runs on Linux x86_64. The CI job "Bun's programs" is the reference setup, and `.github/workflows/ci.yml` has its exact steps. The playground build and preview also run on macOS.

| Tool | Version | Used for |
| --- | --- | --- |
| Rust | nightly `nightly-2026-09-15`, pinned in `rust-toolchain.toml`, with the `wasm32-wasip1` target | Every crate |
| WASI SDK | 35.0 | C and C++ parts: SQLite, BoringSSL, WebKit support libraries |
| Bun | 1.4.4 | Build scripts, tests, the web apps |
| Node.js | 26 or later | Runtime TypeScript transpile step, host scripts and lexical spread eval |
| cmake, ninja, nasm, clang, libclang-dev, pkg-config, ruby, gperf, bison | Current distro packages | Native dependency builds |
| Binaryen | 133 | `wasm-opt`. All three programs use it. |

`env.sh` sets the toolchain environment, and every build script sources it. Its defaults point at the maintainer's workstation layout under `/work/cache`. Override `RUSTUP_HOME`, `CARGO_HOME`, `WASM_TOOLS`, `WASI_SDK_PATH`, `BUN_WASM_SYSROOT` and `CARGO_TARGET_DIR` before sourcing it to use your own paths. The default `BUN_WASM_SYSROOT` is named after the pin of the C library in `scripts/waffle-release-inputs.json`, so the first guest build after a Waffle update builds a matching sysroot. Large builds need several GB of RAM, so lower `-j` on a small machine.

## Build Bun's programs

Bun is three Wasm files. A page needs the first; the kernel loads the other two when a command asks for them.

```sh
source env.sh
scripts/sync-bun.sh                          # clone oven-sh/bun at the pinned commit and apply patches/bun
scripts/build-bun-browser.sh                 # dist/bun-browser.wasm: bun run, test, build, exec
scripts/build-bun-pm.sh                      # dist/bun-pm.wasm: install, add, remove, update, pm
scripts/build-yarr.sh && scripts/build-bun-tools.sh   # dist/bun-tools.wasm: lint, fmt, check
```

The linter uses WebKit's Yarr regular expression interpreter and Bun's number conversions. `scripts/build-yarr.sh` prepares ICU, WTF, bmalloc, generated headers and Unicode tables. `bunwasm-lint-native` compiles Yarr with WebKit's compiler flags. Set `YARR_BUILD_DIR` to choose a new prebuild directory.

Next to each file a build writes

- `<file>.prepared.json`: how the kernel has to load it. A page without this receipt prepares the program itself, once, which takes seconds.
- `<file>.build.json`: from which sources it was built ([Guest build receipts](guest-build-receipts.md)).
- `<name>.named.wasm`: the same module with its function names, for profilers. The shipped file has none, because every visitor would download several MB for nothing. To profile a local playground or sandbox, copy it as `bun-browser.wasm` into a folder of its own, run `bun scripts/prepare-guest.ts` on the copy, and build the page with `BUN_WASM_GUESTS=<folder>` and `BUN_WASM_KEEP_NAMES=1`. Without the second variable the page builds, CI and a publication refuse a file with names (`scripts/wasm-name-sections.ts`).

Run a build through `bash scripts/with-build-cache.sh <command...>` to use sccache when it is installed. Rust dependencies and CMake's C and C++ objects share the disk cache, and each call owns and stops a private sccache server. Local crates keep Cargo's incremental builds, and Rust `staticlib` packaging always runs through rustc, because the cache does not see all of its native inputs ([the cache contract](bun-patches/rust-compiler-cache.md)). `SCCACHE_DIR` chooses another cache and `BUILD_CACHE=0` turns it off. Set `CARGO_TARGET_DIR` to a folder of this checkout first.

Dev builds and tests keep function names and lines in backtraces with `line-tables-only`. For local variables set `CARGO_PROFILE_DEV_DEBUG=2 CARGO_PROFILE_TEST_DEBUG=2`. Release profiles are unchanged.

## Run a program

There is no command that starts Bun outside a page. `web/` is the quickest way to try something ([Playground](playground.md)):

```sh
bun scripts/base-programs.ts dist/programs
cd web && bun install --frozen-lockfile && bun run dev
```

A repeatable program is a fixture, below.

## Run the tests

| Command | What it checks |
| --- | --- |
| `bun tests/browser/run.ts --programs dist/programs [NAME…]` | Programs that Bun runs in a page, on the kernel: `tests/fixtures/` and `tests/browser/cases/` |
| `bun tests/browser/playground/run.ts` | The built playground, driven like a visitor |
| `bun tests/browser/sandbox/run.ts` | Real projects from npm in the built sandbox |
| `scripts/test-web-host.sh --unit` | Types and unit tests of the page's side |
| `bun run quality` | Lint, types, unused code, duplicates and Rust checks ([Code quality](code-quality.md)) |
| `bun run check && bun test ./tests/package/*.test.ts` | The package |

The first needs the programs of the base system beside Bun's own, and a browser:

```sh
bun scripts/base-programs.ts dist/programs
bunx playwright install chromium
bun tests/browser/run.ts --programs dist/programs console-colors
```

`--browser firefox` and `--browser webkit` run the others. Without names it runs all of them, about 650.

To add a fixture, make `tests/fixtures/<name>/` with an `index.ts` and an `expected.txt` that says what Bun itself prints:

```sh
cd tests/fixtures/<name> && bun index.ts | sed -E -f ../../normalize.sed > expected.txt
```

Optional files beside it:

| File | What it does |
| --- | --- |
| `cmd` | The arguments of Bun, one per line, in place of `run /index.ts` |
| `run.sh` | A shell script in the system, in place of `cmd`. For several programs together |
| `args`, `env`, `stdin` | Arguments of the script, its environment and its input |
| `expected_exit`, `expected_stderr.txt` | The status, and what it writes to the error output |
| `limit_seconds` | How long it may take. The default is 60 |
| `bun.lock` | The packages of its `package.json`. The runner installs them on your side before the page gets the folder |
| `skip-browser` | Why no browser can run it, in one line |
| `manual` | For readers: why `expected.txt` is written by hand and not what Bun prints |

What the engine of one browser does otherwise stands in the table `tests/browser/differences.ts`.

## Update the Waffle release closure

Update the exact `@waffle-os/runtime` npm pins in the manifests that install it, and keep the
`waffle` npm alias on the same version. Set the root `waffleHostInterface` to the interface of
that runtime. Root and Web use Bun's isolated linker so both names resolve to one physical package.
Run `.github/scripts/update-waffle-records.sh` to refresh `scripts/waffle-release-inputs.json`.
It checks npm integrity against the release tag, and that the installer and the pin of the C library
in the archive are those of the tagged source. A failure keeps the old record.
The programs of the system have their own pin in `scripts/base-programs.json`.

Regenerate the lockfiles with Bun, then verify frozen installs in all three scopes.
Run the normal quality and package checks, and every program in a page.

## Build and test with parts that have no release

`BUN_WASM_KIT` names a folder with `runtime/` (the package `@waffle-os/runtime`), `sysroot/`, `programs/`
(programs of the system with their `manifest.json`) and `guests/` (Bun's programs with their receipts).
`env.sh`, the build scripts and `tests/browser/run.ts` take their parts from there instead of the pinned
releases and `dist`. No committed file chooses a kit. `WAFFLE_DEV_SYSROOT` with `scripts/build-wasi-sysroot.ts`
makes its sysroot from a C library that was built locally.

`scripts/build-kit.sh` builds such a folder from commits. Its guests go into the kit and not into `dist`, and their receipts
say that they link a local C library. A build for the public refuses a kit and guests with such a receipt.

## Change Bun's source

`vendor/bun` is git-ignored and `scripts/sync-bun.sh` re-creates it. Make changes there as commits on the `wasm` branch, never as loose edits, because the sync script refuses a checkout with local changes.

1. Commit the change on the `wasm` branch inside `vendor/bun`. Keep it small: add `target_os = "wasi"` arms and host hooks.
2. Run `scripts/export-patches.sh` to rewrite `patches/bun/*.patch`.
3. Add or update your own classified record under [`docs/bun-patches/`](bun-patches/) in the same change. Record the upstream path and revision, what changed, and why.

[ADR 005](adr/005-patch-bun-minimally-and-keep-a-ledger.md) explains the policy.

## Write runtime code

- Write new code in TypeScript. Do not hand-write JavaScript or commit compiled JavaScript unless a build step forces it.
- Use Rust for native work: filesystem, sockets, crypto, compression, parsing.
- Prefer Bun's own `src/js` modules through the builtin loader over writing new ones ([Bun JavaScript builtins](bun-builtins.md)).
- Write new runtime factories in `crates/bunwasm-runtime/src/js/*.ts` ([Runtime TypeScript](runtime-typescript.md)).

## Where to read next

| To change | Read |
| --- | --- |
| The browser engine or module loading | [The browser engine](engine-browser.md) |
| Files, processes, waiting | [What Bun needs from the system](host-abi.md) |
| Network functions | [Network](network.md) |
| The installer | [Installing npm packages](install.md) |
| A release | [Publish Bun's programs](program-publishing.md) |
| Stack behavior | [Stack overflow in wasm](stack-limits.md) |
| How it all fits | [Architecture](concepts/architecture.md) |

The repository takes no GitHub issues. [Agent instructions](../AGENTS.md) hold the conventions agents follow.

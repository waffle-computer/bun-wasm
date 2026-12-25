# Code quality

Run both groups of blocking checks from the repository root:

```sh
source env.sh
bun install --frozen-lockfile
(cd web && bun install --frozen-lockfile)
(cd sandbox && bun install --frozen-lockfile)
(cd site && bun install --frozen-lockfile)
scripts/sync-bun.sh
scripts/sync-crypto.sh
cargo install cargo-machete --version 0.9.2 --locked --jobs 1
# WASI_SDK_PATH must contain WASI SDK 34.0. CI verifies the release archive hash.
bun run quality
```

On this machine, run the last command through the shared heavy runner. Use one Rust
compile job by default; `QUALITY_RUST_JOBS` can raise that on larger runners.
The command stops at the first failure. Existing package, bundle, browser and
runtime test jobs remain separate blocking checks. CI disables Rust debug symbols
and incremental compilation to limit runner disk use.

CI runs `bun run quality --javascript` on every PR and main push. The package
job owns `tsconfig.package.json`; the web job owns the runtime-factory type check.
`quality:types` owns the scripts/site and broader web/sandbox quality projects.
Every linted TypeScript and JavaScript file belongs to a TypeScript project.
The root `tsconfig.json` is a solution file that references each project, so
editors and type-aware lint find the owning project for any file.
`tsconfig.tooling.json` covers host tests and tools outside the other projects,
and `quality:types` checks it. `tsconfig.guest.json` gives type information to
lint, but `tsc` does not check it. It covers programs that run inside the guest
or against injected harness globals, the dormant Hermes tools, sandbox template
sources whose framework packages are not installed at the root, the frozen
benchmark baseline, and `tests/linker/quickjs/ordinary-main.ts`, which does not
type-check against the current package API.
The quality negative controls still rerun individual gates with invalid input.
Those are required failure checks, not duplicate successful coverage.

The same always-on job is the sole owner of the lightweight CMake preflight suite.
It runs independently of native selection, so changes to its tests, timeout helper,
shell entry points, shared helpers or shim inputs cannot skip the suite. These
checks configure tiny fixtures; they do not build JSC, BoringSSL or Rust.

The CMake suite detects real native C/C++ compilers once, backs up that fixture,
and restores it at the same absolute path after each case. Every case still runs
CMake to generate its own cache and Ninja rules, including the COMPILE/LINK
sysroot overrides. The backup is not a relocatable build or a compiler stub.
A regression checks that native and foreign-sysroot rules differ without repeating
compiler identification or ABI probes. Both the initial detection and each
reconfiguration retain the 15-second process-tree deadline. Failed configures
print stdout as well as stderr, so compiler-probe progress is not lost.

This removes redundant compiler probes from the cache-guard tests. A hosted run once timed out in a static C ABI archive probe, with `ar` in state D. The cause of that stall is not established.
The initial real compiler detection remains subject to host failures.

`scripts/ci-changes.ts` decides whether a pull request can change what Bun's programs
do. It examines the entire Git diff, including deleted and renamed files, with no API
path-count limit, against the PR merge base. Everything counts except documents,
examples, the sites and the tests that have jobs of their own. Invalid or unavailable
comparisons fail the job instead of skipping Rust. A push to `main` always counts.
Then these jobs run:

- **`Native quality checkpoint`** runs Clippy, the host tests, the WASI feature graphs
  and the TLS probe.
- **`Bun's programs`** builds `bun-browser.wasm`, `bun-pm.wasm` and `bun-tools.wasm`,
  prepares them for the kernel and hands them on with their receipts.
- **`Programs in a page`** runs every fixture and case with these programs in Chromium,
  Firefox and WebKit (`tests/browser/run.ts`). The programs of the base system come from
  the release that `scripts/base-programs.json` names, and are checked against its digest.
- **`Runtime`** runs the checks that need Rust or the WASI SDK, see
  [Feature-owned check discovery](check-discovery.md).

`Bun's programs` restores or builds [JavaScriptCore's libraries](ci-jsc-cache.md), because
the linter in the tools uses its regular expressions. The hosts of QuickJS, JavaScriptCore
and SpiderMonkey don't run on this kernel, so no job builds or tests Bun with them.

The owner withdrew Hermes publication on November 1, 2026. Its native VM, side,
embedding, and app gates are retired rather than recorded as passing. The
`quality-no-hermes-publication.json` check rejects its return to shipped selectors
or publication contracts. Generic formatting and source-integrity scans still cover
retained source, but normal Clippy and workspace tests exclude the two dormant
Hermes crates. Their old synthetic probes now live under `hermes/`, outside
normal check discovery.

Host Clippy covers all test/example targets once. Host tests run once, in release
mode, including integration and documentation tests. Both WASI feature graphs
remain checked; their features are not interchangeable. All Clippy commands use
`--no-deps` so upstream dependencies compile but do not become lint targets.

The native job keeps `CARGO_TARGET_DIR` at the explicitly cached workspace
`target/`, rather than an uncached runner-temp directory. It caches the complete
Cargo target and registry, including vendored path dependencies, test binaries
and workspace crates. Swatinem's target cleaner excludes in-repository path
dependencies outside the workspace, including Bun's large parser crates; the
native job uses an explicit cache instead. The job sets checksum freshness, but
the pinned nightly ignores it (rustc gets no checksum flag), so Cargo decides
freshness from modification times for Rust sources, embedded files and
build-script inputs alike. `quality-input-times.ts` records
content hashes and timestamps inside the cached target. Before compiling, it
restores timestamps only for unchanged files and directories under the owned
source/build-input roots, including the `tests/` files the runtime embeds.
Changed, added or renamed inputs get a fresh time. It runs again right after the
WASI lint probe, which rewrites a source file. The rustup cache holds every
`rust-toolchain.toml` component, so rust-src keeps its timestamps and the QuickJS
engine's `-Zbuild-std` target stays fresh.
This keeps a fresh checkout from rebuilding every embedded runtime or C archive,
without hiding real edits. Symlinks are fingerprinted without modifying targets.
Rustup, Bun downloads, pinned upstream sources, the fixed WASI SDK and the patched
sysroot each have caches. The sysroot cache key includes the host build tools and
builder/dependency inputs; its existing receipt still verifies every tool and
archive. The refined Cargo cache keeps upstream patches, third-party inputs, the
WASI crypto toolchain, its CMake toolchain and guard, and Rust gate/build inputs.
Cargo explicitly watches the crypto toolchain and CMake guard, and the timestamp
receipt fingerprints those source files too. JavaScriptCore's libraries stay in a cache
of their own. The old full native key remains as a fallback while the refined layer proves
reuse. A source hash refreshes each cache after crate or compiled process-request fixture
edits, with a same-toolchain/input restore prefix for reuse.
Cache logs show restored paths,
keys, sizes and hits. A hit alone is not proof that Cargo reused build output.

Moving native work to an external machine requires an approved runner or
an authenticated dispatcher. CI does not silently skip those checks when no
private executor is configured.

## Coverage and versions

- Oxlint 1.96.0 (`quality:lint` via `scripts/quality-lint.ts`) checks owned JavaScript
  and TypeScript, including runtime polyfills, package code, web, sandbox, scripts and
  tests. Correctness and unused-variable rules are errors, control-flow depth is limited
  to 3, `else` / `else if` after `return` (`no-else-return` with `allowElseIf: false`)
  and nested ternaries (`no-nested-ternary`) are errors, and complexity is limited to 40.
  Lint runs with `--type-aware`, so rules such as `prefer-nullish-coalescing` and
  `no-base-to-string` see the TypeScript types. `prefer-nullish-coalescing` reports only
  `||` on object-typed values; `||` on strings, numbers and booleans, and explicit
  ternary or `if` null checks, keep their own semantics. Both rules are off for
  `crates/bunwasm-runtime/src/js/*`: its parameters are typed, but untyped JavaScript
  callers can pass `false`, `0` or `""` where Node and Bun fall back with `||`, and
  converting a caller's value with JavaScript ToString is the behavior being implemented.
  Pre-existing Oxlint `no-nested-ternary` diagnostics are pinned by context-bound SHA-256 hashes (filename,
  enclosing declaration path, and diagnostic span) in
  `.oxlint-nested-ternary-baseline.json`, and `quality:lint` rejects any baseline growth or stale entries
  against the comparison commit. Adding a new nested ternary, moving or wrapping a grandfathered body
  in another function, leaving an unused allowance after cleanup, or running `--write-baseline` to expand allowances all fail CI.
  Unqualified browser-global `name` is forbidden, so a renamed local cannot
  silently capture `window.name` inside a callback.
  Guest fixtures deliberately testing invalid input under `tests/fixtures`,
  `tests/build` and `tests/jsc` are not host source. Intentional classic-script
  factory evaluation and ABI-specific operations have local explained exceptions.
- Unknot 0.1.2 (`quality:structure` via `scripts/quality-structure.ts`) checks module
  structure across `src/` and `web/src/` in one unified graph (configured in `.unknot.json`
  and `tsconfig.unknot.json`, with pre-existing debt recorded in `.unknot.allow`), rejecting
  new structural findings (including cross-boundary cycles), any new `.unknot.allow` entry,
  any removed `# rules:` rule, any `.unknot.json` change that disables/weakens a rule, drops
  a project, or adds an ignore pattern, and any `tsconfig.unknot.json` scope shrinkage
  compared to the CI base commit.
- TypeScript 7.0.2 runs strict runtime-factory, package, scripts/site, web and sandbox projects.
  Both application quality projects include authored TS test files and their
  browser/worker entrypoints. Legacy JS gets correctness lint, not a claim of
  strict JS type coverage. The existing runtime factory type tests remain in CI.
- Knip 6.41.0 checks unused files, exports, types and dependencies. Package exports
  and package commands are discovered by its plugins. Explicit entries describe
  scripts called from shell/Python, browser-bundled guests, workers and benchmark
  fixtures whose paths are passed to bundlers dynamically. They are not a list of
  every source file. `benchmark:` is a build-time module namespace; `unshare` and
  `ss` are OS commands; `build.mjs` runs in the upstream streams checkout. The
  unresolved Unicode/space fixture specifier is intentional guest input.
  `process-bench-baseline.ts` compiles against a frozen Git snapshot in the benchmark
  runner. Its retired imports are deliberately unresolved in the current tree; it
  stays linted and clone-scanned, but is excluded from the current-API type project.
- jscpd 5.4.1 checks owned TS, TSX, JS and Rust together. Exact scans use mild token
  matching, at least 100 tokens and 10 lines. Structural function comparison uses
  `--similarity 0.8` and at least 40 AST nodes. The larger node floor avoids
  trivial getter/forwarder matches. jscpd itself omits test functions from its
  structural analysis; exact matching still includes the configured tests.
- Rust uses `nightly-2026-09-15`, the existing pinned Bun toolchain. Every authored
  Rust file under `crates/` is formatted, then all 14 workspace crates and all host
  targets get Clippy with `-D warnings`, locked workspace tests, and
  cargo-machete 0.9.2. Tests run in release mode. No whole authored crate is excluded. These are native-host
  default-feature checks.
- `quality:wasi` runs locked production Clippy on `wasm32-wasip1` with
  `-D warnings`, once with QuickJS defaults and once with the browser build's
  `engine-host,bun-transpiler,bun-build` features and no defaults. Both commands
  explicitly select the ten authored production crates: CLI, runtime, build,
  glue, POSIX, semver, crypto-sys, transpiler, the engine-independent bun-jsc
  shim and its host proc-macro. Dependencies alone are not
  Clippy primary packages. WASI SDK 34.0 is required. The quality environment
  removes `RUSTFLAGS` and `CARGO_ENCODED_RUSTFLAGS`, replaces the target's warning
  cap with `-C link-self-contained=no`, and leaves the general build environment
  unchanged. Native `--all-targets` cannot see these WASI-only paths.
- After both target configurations pass, the WASI gate temporarily appends a
  `needless_bool` violation to the actual cfg(wasi) POSIX library. A focused
  production Clippy command for the POSIX crate must reject it with exit 101 and the expected lint
  and source path. The probe restores the original bytes in `finally`; signal
  handlers stop its Cargo process group before restoration. A compile-only gate
  cannot satisfy this control.

The WASI JSC engine and lint/format tools are not included in that target check.
Their build scripts require generated WebKit headers, JSC archives and a Yarr
compile database from `scripts/build-jsc.sh`. A stock WASI SDK cannot provide
those artifacts. Their host workspace code remains checked, but this is not a
claim of full WASI JSC/tools coverage. Run their existing supported build scripts
with the matching JSC build inputs to verify that separate configuration.

## Upstream boundaries

`vendor/` and `third_party/` contain pinned upstream implementations and patches.
They compile as dependencies but do not inherit our formatting/Clippy policy.
Bun's own rustc deny settings remain active. Patch 0013 fixes WASI cfg gaps and
allows only `dead_code` on named native poller/watcher items unused on WASI.
There is no crate-wide warning cap or new authored-source lint suppression.
Unchanged dependency warnings, such as Wasmi's, remain visible.
Three unchanged Bun graph modules included with `#[path]` are explicitly marked
at their inclusion sites. Authored graph facades, Rust adapters and JS polyfills
remain checked. rustfmt uses an explicit owned file list and `skip_children=true`
so following those module paths cannot reformat Bun's source.

The generated bundles `temporal.js`, `streams_polyfill.js`, `node_stream_core.js`,
`ws_builtin.js` and `bun_console_constructor.js`, plus generated guest metadata,
are excluded from lint/clone scans. Their generators and authored wrappers stay
covered. See [the source ledger](bun-patches.md) for provenance.

## Fixed duplicate baseline

`.jscpd-baseline.json` records native clone fingerprints, not a percentage budget.
`quality:duplicates` uses `--baseline`, `--fail-on-new-clones 0` and
`--fail-on-empty`. Renaming a local variable does not bypass structural Rust
comparison. Removing one baseline clone does not buy room for a different clone.
The initial baseline contains 21 clone pairs, including 8 Rust pairs,
with 459 files scanned. Five TS pairs come from test setup added by main while
this PR was being implemented: two poll-test pairs, two runtime-root fixture pairs, and one
spawn-outcome test pair. They are recorded in this initial baseline, not admitted by
a percentage allowance. Refresh counts
with the current scan when reviewing a baseline edit.

Do not update the baseline to make an unexplained regression pass. If an
intentional duplicate is necessary, review its source and the baseline change
in the same PR.

The site's two pages are separate Remix 3 apps over different page models. Their
root components are one recorded structural clone (`887d24fd0e8ffb40`, 15 lines):
each subscribes to its own model's `change` event and lays out its own header and
panes. Sharing that would need a generic root taking a model and children, a layer
that saves one line.

Components can be shared between the pages. The terminal Copy button lives in
`web/src/copy-button.tsx`; the sandbox bundles it with `web/`'s install of
`@remix-run/component`, as it already bundles `bash-web` and the `waffle-*`
programs from `web/`. That second install adds 1,247 bytes of JSX, mixin and `on`
code to the sandbox page (+1,364 bytes raw, +468 gzipped on the built `main.js`).
The button works on both built pages in Chromium.

Each remaining baseline entry has count 1 and a reviewed one-line reason. The scan configuration and
zero-new-clone limit stay unchanged. Both existing copy-rejection probes remain
blocking.

Do not use `jscpd --update-baseline`. Remove the source duplication first, then delete only the reviewed numeric fingerprint key and its required one-line reason in the same change. The duplicate gate compares the resulting allowance map with the immutable merge-parent baseline, so adding a new key or increasing a count fails.

`quality:probes` injects temporary unused-variable, ambient-global, type, unused-file, exact-duplicate and
structural-Rust violations and verifies each real gate fails. The baseline must pass before any injection. Every synthetic
file is removed in `finally`. The structural probe changes names, literals and
one statement, so it does not merely prove exact matching twice.

Run individual checks with `bun run quality:lint`, `quality:types`,
`quality:unused`, `quality:duplicates`, `quality:probes`, `quality:rust` or
`quality:wasi`.
Apply Rust formatting with `bun scripts/quality-rust.ts --write`.


## CI work ownership and measurements

The package job's locked install runs `prepare` and builds the package once.
Quality and native installs use `--ignore-scripts`; their checks consume source,
not the generated package. `Web browser` builds the supervisor, interruption and
process-pipe fixtures once and runs them in all three browsers. The three jobs of
`Programs in a page` download the programs that `Bun's programs` built in the same
run. Missing artifacts fail, rather than rebuilding.

Native tool setup first checks the runner's existing commands and libclang.
Only missing tools require apt; that fallback removes the known slow HTTP mirror.
The fixed SDK cache no longer includes the changing patched sysroot. Native
cache restore/save are separate; only a cache miss writes a complete snapshot
after the launcher check passes. Keys identify inputs, never run IDs or attempts.
Only quality writes the shared Bun download cache. Other jobs restore it.

`native-cargo-v2` puts compatibility inputs before the Cargo and source hash.
The restore prefix retains the OS, architecture, host build tools, Rust toolchain,
Cargo config, SDK and job configuration, upstream pins and patches, native C/C++
sources and build scripts, and sysroot inputs. The workflow itself is hashed so
an SDK pin or compiler-command change cannot select an incompatible v2 target.
Host build tools means the `--version` output of the compilers, CMake, Ninja,
Make, NASM, pkg-config, the JSC code generators (Ruby, Perl, Python, gperf,
Bison), glibc and libclang. The runner image version is not part of any Rust
key: image updates change many unrelated packages, and keying on them forced a
cold JSC and Cargo rebuild (about 48 minutes) on every image rollout.
`Cargo.*` stays in the exact-key suffix. Cargo validates manifest, dependency,
feature, profile, and Rust source fingerprints after a compatible prefix restore.
The existing input-time check restores timestamps only for unchanged content.

This namespace change cannot match old `native-cargo-v1` or `native-v4` entries.
The first eligible run needs a new v2 snapshot unless the narrower `native-v4` fallback matches. Its compatibility prefix is
unchanged; its primary and save keys now also identify the tools builder and
workflow producer. That fallback runs only when v2 restored nothing,
so it cannot overlay a v2 prefix hit. The v2 save follows the build and the check of
the programs, the v4 save the native quality gates and the linked TLS probe. Exact hits do
not save again. Later compatible main-run logs must show the actual restored key and compile counts before any
savings claim. Historical cold and warm timings do not measure this change.

To compare completed runs and keep timestamped cache/build evidence:

```sh
bun scripts/ci-report.ts RUN_ID ATTEMPT > summary.md 2> cache-build-evidence.log
```

The optional attempt selects one rerun. Total execution wall time spans its first
job start through its last job finish, excluding queue time and pauses between attempts.

Inspect `gh api --paginate repos/waffle-computer/bun-wasm/actions/caches` before
changing cache policy. Closed PR caches are isolated from later PRs but still
consume the shared quota. Pull requests don't save native Cargo snapshots:
re-saving a compatible restore added 1.4 GB per push and evicted main's entries,
including the 2 GB of JavaScriptCore's libraries. Remove only identified obsolete
entries, not live branches or the main-branch toolchain/build caches. Process bundles
and the programs are short-lived run artifacts, not more entries in the repository's
cache quota.

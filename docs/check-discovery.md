# Feature-owned check discovery

Add one `checks/<owner>-<feature>.json` file for a new script test or native fixture:

```json
{
  "owner": "runtime",
  "path": "scripts/example.test.ts",
  "localRuntime": true
}
```

The prefix of the file's name must match the owner. `scripts/test-checks.ts` rejects unknown
fields, absent files, symlinks, unsafe paths and duplicate owners. It sorts by repository path
and starts each command directly, without a shell.

| Owner | What it holds | CI job |
| --- | --- | --- |
| `quality` | Tests of scripts, workflows and tools | `Source quality` |
| `package-extra` | Tests of the package beside `tests/package/` | `Source quality` |
| `cmake` | Checks of CMake's cache and toolchain | `Source quality` |
| `web` | Source-only checks of the page's side | `Web host unit and types` |
| `web-browser` | Checks in a browser that need no build of Bun | `Web browser` |
| `runtime` | Checks that need Rust, the WASI SDK or both | `Runtime` |
| `native-probe` | Checks of a linked native program | `Native quality checkpoint` |
| `native` | Fixtures for the native launcher | none, they wait |
| `browser-guest` | Checks that open the playground or the sandbox | none, they wait |

Programs that Bun runs are not checks in this sense. A folder in `tests/fixtures/` or
`tests/browser/cases/` with an `expected.txt` is found by `tests/browser/run.ts`, which runs it
on the kernel in a page. CI does so in Chromium, Firefox and WebKit, in the jobs
`Programs in a page`. A new program needs no manifest.

## Checks that wait

`"waiting": "<reason>"` keeps a check registered but out of every run. Use it only for a check
that can't run at all for now, and say in one sentence what it needs. A run of its owner prints
how many wait. This prints all of them with their reasons:

```sh
bun scripts/test-checks.ts waiting
```

The owners `native` and `browser-guest` wait as a whole, so their manifests don't carry the field.
A test fails when CI runs no job for an owner that has checks which don't wait.

## Fields

- **`batch`** groups the checks of `web`, `web-browser`, `runtime` and `native-probe`. The batches of
  `web` run one after the other, and a failed one stops a local run. `scripts/ci-web-browser-run.ts`
  gives each file of `web-browser` its own time limit and runs the others after a failure.
- **`localRuntime`** adds a check of `runtime` or `web` to the local `check-runtime.sh`. It does not
  add a second job in CI.
- **`inputs`** is a nonempty list of exact repository paths that a `runtime` or `native-probe` check
  reads. A lightweight `cmake` check must not start a live probe.
- **`isolation: "process"`** lets a `runtime` check run beside others, see below.
- **`engines`**, **`profile`** and **`entry`** belong to `native` checks. They name the engines of a
  fixture, the build with shared memory, and a second command of the same fixture. They stay with
  the launcher that reads them.

Package tests in `tests/package/` and the tests in `web/tests/` are found by their folder. Do not
register those files too.

## Runtime checks beside each other

`BUN_WASM_RUNTIME_JOBS=3` is set in CI. Files without `isolation` run in one Bun process, one after
the other. At the same time, files with `"isolation": "process"` start in processes of their own, and
another begins as soon as a place is free. Only mark a check that writes private scratch files and
only reads what others also read. Checks that use one build target together stay in the first group.

Without the variable, or with `1`, all files run in one process. Other values fail before the first
check. With 2 workers `RAYON_NUM_THREADS` is 2, with 3 or 4 it is 1. `TMPDIR` and `WASM_TABLE_TMP`
lie below one temporary folder, which is removed when all processes have ended. A failure starts no
further file and waits for the running ones. Each file keeps its own time limit, and there is none
over all of them.

## The TLS probe

`Native quality checkpoint` records the exact host and WASI archives that its Cargo commands wrote.
After the quality gates it links the TLS probe once and inspects it, then runs `native-probe`. The
record names the run, the attempt, the source, the compilers, the SDK, the sysroot, the archives, the
link map, the symbols and the link commands. A missing input fails the job. The source tests of the
fixture do not stand in for this live check.

## Try it

```sh
source env.sh
bun scripts/test-checks.ts runtime --list
bun test scripts/test-checks.test.ts scripts/ci-quality.test.ts
```

Feature pull requests also run `scripts/feature-versions.ts <base-sha> <head-sha>`. It rejects changed
versions of the package, of Cargo and of local lockfiles. Release and required consumer-pin pull
requests carry the label `release` or `consumer-pin` instead.

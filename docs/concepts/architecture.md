# Architecture

This page explains how Bun runs in a browser tab and why the project has the shape it has. For exact signatures, read the reference pages it links to.

```mermaid
flowchart TB
  subgraph tab["Browser tab"]
    page["Your page: editor, terminal, preview"]
    fetches["The page's fetch service"]
    subgraph waffle["Waffle kernel"]
      procs["Processes, pipes, signals"]
      fs["Files"]
      net["Sockets"]
    end
    subgraph worker["Worker of one process"]
      hostjs["browser engine: V8, SpiderMonkey or JSC with JIT, outside Wasm"]
      subgraph guest["bun, wasm32-wasip1"]
        cli["bunwasm-cli: run, test, build; package commands go to bun-pm"]
        bunrs["Bun's Rust crates: transpiler, bundler, resolver, semver, parsers"]
        rt["bunwasm-runtime: module loader, event loop, Bun APIs, node modules, web APIs"]
        trait["Engine trait"]
        qjs["QuickJS-ng side module"]
        jsc["JavaScriptCore side module, interpreter only"]
        sm["SpiderMonkey side module, experimental"]
        libc["Waffle's C library"]
      end
    end
  end
  page --> waffle
  cli --> bunrs
  cli --> rt
  rt --> trait
  trait --> qjs & jsc & sm
  rt -.->|"browser-engine build"| hostjs
  bunrs --> libc
  rt --> libc
  libc --> procs & fs & net
  net -->|"/run/bun/fetch.sock"| fetches
```

The guest box is either one Wasm module for the `browser` engine, or a core module paired with an engine side module for the in-Wasm engines. Everything outside it is the kernel's and the page's job.

## What is Bun's and what is ours

The architectural goal is to compile and reuse as much of upstream `vendor/bun` as possible without sacrificing browser cold-start speed or Wasm size. Speed and size come from platform boundaries (browser native JIT by default, lazy optional engines and tool/package-manager binaries, browser `fetch()`, and the Waffle kernel), not from maintaining custom reimplementations of Bun's Rust or JavaScript logic. See [Upstream vs. ours](../upstream-vs-ours.md) for the full subsystem inventory and cutover plan.

Two kinds of code sit in the guest today.

Bun's own Rust crates, including the transpiler, bundler, resolver, package installer (`bun_install`), `bun_semver`, data parsers and glob, compile to `wasm32-wasip1` from a pinned checkout of `oven-sh/bun`. The pin lives in `scripts/sync-bun.sh`, which rebuilds `vendor/bun` from that commit plus the patches in `patches/bun/` at the v1.4.5 pin. Those patches add `target_os = "wasi"` arms and a few host hooks without rewriting Bun. [Changes to Bun and other upstream source](../bun-patches.md) lists every patch, copied file and adapter.

The runtime is ours. `crates/bunwasm-runtime` implements the module loader, event loop, `Bun.*`, `process`, `node:*` modules and web APIs. It reuses Bun's own JavaScript wherever that code runs without JavaScriptCore internals; [Bun's generated builtins](../bun-builtins.md) supply many `node:*` modules, and Rust natives plus hand-written JavaScript fill the gaps. Package-manager commands (`install`, `add`, `remove`, `update`, `pm`, `why`, `outdated`, `link`, `unlink`, `patch`, `dedupe`, `prune`) and multi-script workspace runners (`--filter`, `--workspaces`, `--parallel`, `--sequential`) run upstream `bun_install` and `filter_run`/`multi_run` inside a separate lazy `bun-pm.wasm` guest (`crates/bunwasm-pm`), while `crates/bunwasm-runtime` keeps a thin `bun x` runner that delegates installs to it and a bundled SQLite behind `bun:sqlite`.

That split gives a rule of thumb for bugs. Syntax, bundling and resolution behave like Bun because they are Bun. Everything else behaves like Bun to the degree our runtime matches it, measured in [Compatibility](../compatibility.md).

## One runtime, four engines

The runtime talks to JavaScript through the `Engine` trait in `crates/bunwasm-runtime/src/engine.rs`. Four implementations exist, each with its own guest build. The three in-Wasm engines ship as a Bun core module plus an engine side module that links into the core's memory at load time:

- `quickjs` runs JS on QuickJS-ng inside Wasm, using `bun.wasm` and `quickjs.wasm`.
- `jsc` runs JS on JavaScriptCore without JIT inside Wasm, using `bun-jsc.wasm` and `jsc-engine.wasm`.
- `spidermonkey` runs JS on SpiderMonkey inside Wasm, using `bun-spidermonkey.wasm` and `spidermonkey-engine.wasm`. It is experimental and opt-in, so the package registers it only when requested and the playground labels it experimental. See [SpiderMonkey host integration](../spidermonkey-host-plumbing.md).
- `browser` leaves the JS engine out of Wasm and runs JS on the worker's own engine with JIT, using `bun-browser.wasm`.

A page runs the `browser` engine. The other three wait until the kernel can load a program made of two modules. All four passed the 2026-11-23 framework matrix; see [Compatibility](../compatibility.md#frameworks-in-the-browser).

Bun's engine is JavaScriptCore, so running Bun's own runtime on it is the obvious first thought. Two facts block that path. JavaScriptCore cannot JIT inside Wasm, so it runs as an interpreter, and Bun's C++ bindings depend on JavaScriptCore internals and assume a 64-bit address space. A spike showed a single-threaded port of the real runtime was feasible but huge, so we started on QuickJS instead. JavaScriptCore runs our runtime through the `Engine` trait as an interpreter and does not use Bun's C++ bindings. See [ADR 001](../adr/001-three-engines-behind-one-runtime.md).

The `browser` engine takes the opposite tradeoff. It leaves the JS engine out of Wasm and runs user code plus the runtime's JavaScript on the engine the worker already has: V8 in Chromium and Node, SpiderMonkey in Firefox, JavaScriptCore with JIT in Safari. The Wasm guest keeps argument parsing, resolution, the transpiler, the bundler, SQLite and the filesystem. It runs with JIT and is the least faithful of the four, because promise state, `AsyncLocalStorage` and import cycles need workarounds; see [The browser engine](../engine-browser.md).

## The system below

Bun is an ordinary program of the Waffle kernel, with no imports of its own. Its Rust code calls the C library, and the C library calls the kernel, for files, processes, pipes, signals, sockets and waiting. So a Bun process is a process like every other: a shell can start it, pipe into it and kill it, and `ps` shows it. [What Bun needs from the system](../host-abi.md) lists the calls and files.

Two things are not in the program:

- **Requests to other computers.** A browser reaches them only with `fetch`. The page answers them on a Unix socket, and the program speaks HTTP over it; see [Network](../network.md).
- **The adapter of the `browser` engine.** It is a JavaScript module that the kernel loads into the Worker of the program, and it runs the scripts there.

## A server request

`Bun.serve` listens on a TCP port of the kernel. Another program connects to it over TCP. A page or a preview tab has no sockets, so Waffle's service worker hands its requests to the page, and the page opens a connection to the same port. The server can't tell them apart.

## Processes and files

Each process runs in a Worker of its own, so the page stays responsive when a program computes. `Bun.spawn`, `node:child_process` and `node:worker_threads` all start processes this way. In the browser, nothing starts a native executable.

All processes share one filesystem, and what one has written is there for every other at once. The app decides whether the browser keeps it ([Embed bun-wasm in a page](../guides/embed-in-a-page.md)).

The package borrows the page's Waffle `Runtime` and never creates or disposes it ([ADR 004](../adr/004-guests-live-outside-the-package.md) covers where the guest comes from). [Embed bun-wasm in a page](../guides/embed-in-a-page.md) shows the call.

## Where things live

- `crates/bunwasm-cli`: the `bun` binary: argument parsing, and wires the transpiler into the runtime.
- `crates/bunwasm-runtime`: runtime, `Engine` trait, host-engine glue, `bun x` runner and JS polyfills.
- `crates/bunwasm-engine-quickjs`, `bunwasm-engine-jsc`, `bunwasm-engine-spidermonkey`: engine side modules behind the `Engine` trait.
- `crates/bunwasm-transpiler`, `bunwasm-build`: Bun's transpiler and bundler behind small APIs.
- `crates/bunwasm-jsc`, `bunwasm-spidermonkey`: JavaScriptCore and SpiderMonkey builds and C APIs.
- `crates/bunwasm-process`, `bunwasm-net`: child processes, signals, waiting, sockets and HTTP over the C library.
- `crates/bunwasm-host`: native launcher on Wasmtime (`bun-wasm`).
- `crates/bunwasm-pm`: lazy package-manager and workspace-runner guest (`bun-pm.wasm`) compiling upstream `bun_install`, `filter_arg`, `filter_run`, and `multi_run`.
- `crates/bunwasm-tools`: lint and format guest (`bun-tools.wasm`).
- `crates/bunwasm-glue`, `bunwasm-posix`: C and POSIX symbols Bun's crates expect on wasm32.
- `src/`: the `bun-wasm` package: adapter installer and guest loader.
- `web/`: the playground: worker, WASI shim, network bridge and terminal.
- `sandbox/`: multi-framework dev-server sandbox.
- `site/`: deploys the sandbox and playground to bun.waffleos.dev.
- `patches/bun/`: the patch series for `oven-sh/bun`.
- `tests/`: end-to-end fixtures, run on QuickJS, JSC and the browser engine.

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
      hostjs["JavaScript in the browser Worker"]
      subgraph guest["bun, wasm32-wasip1"]
        cli["bunwasm-cli: run, test, build; package commands go to bun-pm"]
        bunrs["Bun's Rust crates: transpiler, bundler, resolver, semver, parsers"]
        rt["bunwasm-runtime: module loader, event loop, Bun APIs, node modules, web APIs"]
        libc["Waffle's C library"]
      end
    end
  end
  page --> waffle
  cli --> bunrs
  cli --> rt
  rt <-->|"arguments and results"| hostjs
  bunrs --> libc
  rt --> libc
  libc --> procs & fs & net
  net -->|"/run/bun/fetch.sock"| fetches
```

Scripts and runtime modules run in the Worker. The guest exports calls for the adapter to invoke, including module resolution, compilation and file access.

## What is Bun's and what is ours

The architectural goal is to compile and reuse as much of upstream `vendor/bun` as possible without sacrificing browser cold-start speed or Wasm size. Speed and size come from platform boundaries (the browser JIT, separate installer and tools binaries, browser `fetch()`, and the Waffle kernel), not from maintaining custom reimplementations of Bun's Rust or JavaScript logic. See [Upstream vs. ours](../upstream-vs-ours.md) for the full subsystem inventory and cutover plan.

Two kinds of code sit in the guest today.

Bun's own Rust crates, including the transpiler, bundler, resolver, package installer (`bun_install`), `bun_semver`, data parsers and glob, compile to `wasm32-wasip1` from a pinned checkout of `oven-sh/bun`. The pin lives in `scripts/sync-bun.sh`, which rebuilds `vendor/bun` from that commit plus the patches in `patches/bun/` at the v1.4.5 pin. Those patches add `target_os = "wasi"` arms and a few host hooks without rewriting Bun. [Changes to Bun and other upstream source](../bun-patches.md) lists every patch, copied file and adapter.

The runtime is ours. `crates/bunwasm-runtime` implements the module loader, event loop, `Bun.*`, `process`, `node:*` modules and web APIs. It reuses Bun's own JavaScript wherever that code runs without JavaScriptCore internals; [Bun's generated builtins](../bun-builtins.md) supply many `node:*` modules, and Rust natives plus hand-written JavaScript fill the gaps. Package-manager commands (`install`, `add`, `remove`, `update`, `pm`, `why`, `outdated`, `link`, `unlink`, `patch`, `dedupe`, `prune`) and multi-script workspace runners (`--filter`, `--workspaces`, `--parallel`, `--sequential`) run upstream `bun_install` and `filter_run`/`multi_run` inside a separate lazy `bun-pm.wasm` guest (`crates/bunwasm-pm`), while `crates/bunwasm-runtime` keeps a thin `bun x` runner that delegates installs to it and a bundled SQLite behind `bun:sqlite`.

That split gives a rule of thumb for bugs. Syntax, bundling and resolution behave like Bun because they are Bun. Everything else behaves like Bun to the degree our runtime matches it, measured in [Compatibility](../compatibility.md).

## Script execution

The Worker calls the exports in `engine_host.rs`. It keeps JavaScript objects, promises and the module cache in the browser heap. Plain arguments, results and errors cross the boundary in a binary format. [The browser engine](../engine-browser.md) describes the loader and event loop.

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
- `crates/bunwasm-runtime`: runtime and browser bindings, `bun x` runner and JS polyfills.
- `crates/bunwasm-transpiler`, `bunwasm-build`: Bun's transpiler and bundler behind small APIs.
- `crates/bunwasm-process`, `bunwasm-net`: child processes, signals, waiting, sockets and HTTP over the C library.
- `crates/bunwasm-pm`: lazy package-manager and workspace-runner guest (`bun-pm.wasm`) compiling upstream `bun_install`, `filter_arg`, `filter_run`, and `multi_run`.
- `crates/bunwasm-tools`: lint and format guest (`bun-tools.wasm`).
- `crates/bunwasm-glue`, `bunwasm-posix`: C and POSIX symbols Bun's crates expect on wasm32.
- `src/`: the `bun-wasm` package: adapter installer and guest loader.
- `web/`: the playground: worker, WASI shim, network bridge and terminal.
- `sandbox/`: multi-framework dev-server sandbox.
- `site/`: deploys the sandbox and playground to bun.waffleos.dev.
- `patches/bun/`: the patch series for `oven-sh/bun`.
- `tests/`: end-to-end fixtures in Chromium, Firefox and WebKit.

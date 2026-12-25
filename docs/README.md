# bun-wasm documentation

Start with [Getting started](getting-started.md). Everything else is one click from here.

## Learn

- [Getting started](getting-started.md): run, test, bundle and serve TypeScript in a browser tab, then run the playground locally.

## Do a task

- [Embed bun-wasm in a page](guides/embed-in-a-page.md): register Bun on a Waffle `Runtime` that your page owns.
- [Troubleshooting](troubleshooting.md): symptom, cause and fix for the common failures.
- [Development](development.md): build the guests, run the tests, change Bun's source.

## Understand

- [Project overview](project-overview.md): what runs, the programs a page loads and their limitations.
- [Architecture](concepts/architecture.md): the Worker, Bun and the kernel.
- [Upstream vs. ours](upstream-vs-ours.md): what compiles directly from `vendor/bun`, what is maintained locally, and the phased upstream cutover plan.
- [Decision records](adr/), including [Bun as a kernel program](adr/006-bun-is-a-program-of-the-kernel.md).

## Look up

Status and measurements:

- [Compatibility](compatibility.md): commands, browser tests and known differences.
- [Limits](limits.md), [Memory ceiling](memory-ceiling.md): memory, stack, threads, processes, network, filesystem, browsers.

Interfaces:

- [What Bun needs from the system](host-abi.md): imports, files, processes, waiting and the adapter.
- [Network](network.md): sockets, and how requests get to other computers.
- [Browser package](browser-package.md): exports, ownership, integrity, acceptance gates.
- [The browser engine](engine-browser.md): the host-engine guest and how it differs.
- [Playground](playground.md), [Sandbox](sandbox.md), [Preview origins](preview-origins.md).

Runtime behavior:

- [Installing npm packages](install.md), [Foreign lockfile migration](lockfile-migration.md)
- [TCP sockets](tcp.md), [HTTP response and upgrade compatibility](http-compatibility.md), [The ws builtin](ws-builtin.md)
- [Worker threads](worker-threads.md)
- [Crypto APIs](crypto.md), [Data parsers and glob](parsers-glob.md), [Bun JavaScript builtins](bun-builtins.md)
- [Stack overflow in wasm](stack-limits.md), [Wasm memory views](memory-views.md)

Provenance:

- [Changes to Bun and other upstream source](bun-patches.md): the ledger of every patch, copied file and adaptation.

## Contribute

- [Code quality](code-quality.md), [Browser command deadlines](browser-deadlines.md)
- [A portable backend for Bun's Rust host functions](bun-jsc-backend.md), [Runtime TypeScript](runtime-typescript.md)
- [Guest build receipts](guest-build-receipts.md), [Publish Bun's programs](program-publishing.md)

## Results of earlier versions

- [`app-matrix/`](app-matrix/README.md): historical project runs.
- [`bun-test-suite/`](bun-test-suite/README.md): historical upstream test runs.

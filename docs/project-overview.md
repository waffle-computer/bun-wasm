# Project overview

bun-wasm compiles Bun v1.4.5's Rust toolchain to `wasm32-wasip1` and pairs it with a Bun-compatible runtime, so Bun runs inside a browser tab. Open the [sandbox](https://bun.waffleos.dev/) to install and run real framework starters in your tab, or the [playground](https://bun.waffleos.dev/playground/) for an editor, a terminal with Bun-style colored test and error output, and one-click demos of `Bun.serve`, `bun:sqlite`, `bun test`, `Bun.build`, `bun check`, `Bun.$` and `Bun.file` with a docked server preview.

![The sandbox: the project's files and src/App.vue on the left, the running Vue page with a counter on the right, and Vite's output in the terminal below](assets/sandbox.png)

This project is for playgrounds, tutorials, online editors and browser sandboxes that need Bun and Node code running without a server. It is pre-1.0 and does not replace Bun on your machine.

## What runs

On 2026-11-23, we ran 13 framework starters across four browsers and four JavaScript engines. All 208 combinations passed. Each combination runs `bun install`, starts the dev server, renders the starter page, clicks a counter, edits a source file and waits for the automatic update, runs the production build, serves the built output, and cleans up. Across the 208 cells, the edit step passed with 160 same-document updates across ten frameworks and 48 automatic document replacements across Astro, Angular and Qwik, with no manual reload. The test runner checks document identity and updated text rather than re-reading the counter after the edit.

- Frameworks: Next.js, Nuxt, SvelteKit, Astro, React Router, SolidStart, TanStack Start, Angular, Qwik, Vite with React, Vite with Vue, Vite with Svelte, and Hono.
- Browsers: Chrome and Firefox on Linux, native Safari on macOS, and native iPhone Safari in the iOS 26.5 simulator on macOS. Safari runs use real Safari, not Playwright WebKit.
- Engines: QuickJS, JavaScriptCore, SpiderMonkey, and the browser's own engine.

The guests in the 2026-11-23 run reported Bun 1.4.4. Next.js on desktop Safari with the `browser` engine passed, though Safari's per-tab memory limit still kills that run intermittently on the tested 16 GiB Mac, and no mitigation ships. [Compatibility](compatibility.md) lists the exact revisions, phase rules, historical Bun test-suite results, and unsupported commands.

## How it fits together

```mermaid
flowchart TB
  subgraph tab["Browser tab"]
    page["Your page: editor, terminal, preview"]
    fetches["The page's fetch service"]
    sw["Service worker: hands a preview's requests to the page"]
    subgraph waffle["Waffle kernel"]
      procs["Processes, pipes, signals"]
      fs["Files"]
      net["Sockets"]
    end
    subgraph worker["Web Worker of one process"]
      hostjs["The browser's JavaScript engine, with JIT"]
      subgraph guest["bun, wasm32-wasip1"]
        cli["bunwasm-cli: run, test, build; package commands go to bun-pm"]
        bunrs["Bun's Rust crates: transpiler, bundler, resolver, semver, parsers"]
        rt["bunwasm-runtime: module loader, event loop, Bun APIs, node modules, web APIs"]
        libc["Waffle's C library"]
      end
    end
  end
  page --> waffle
  sw --> page
  cli --> bunrs
  cli --> rt
  rt --> hostjs
  bunrs --> libc
  rt --> libc
  libc --> procs & fs & net
  net -->|"/run/bun/fetch.sock"| fetches
```

The guest binary comes from `crates/bunwasm-cli`. Bun's own Rust crates handle parsing, transpiling, bundling, resolution, semver and data formats. We build them from a pinned `oven-sh/bun` commit, v1.4.5, with 28 small patches that add `target_os = "wasi"` arms and a few host hooks; see [Changes to Bun](bun-patches.md). `bun lint`, `bun fmt` and `bun check` run single-threaded in a separate on-demand guest, `bun-tools.wasm`, from `crates/bunwasm-tools`. The runtime in `crates/bunwasm-runtime` is ours. It implements `Bun.*`, `node:*`, the web APIs, `bun:sqlite`, colored terminal output for `bun test` and errors, and an npm installer in Rust, reusing Bun's own `src/js` builtins wherever they run without JavaScriptCore internals.

The runtime talks to JavaScript through the `Engine` trait in `crates/bunwasm-runtime/src/engine.rs`. In a page it runs on the `browser` engine: the JavaScript engine that the browser already has, with JIT. That is the fastest build, and the least faithful, because standard engines do not expose promise state or native async-context hooks; see [The browser engine](engine-browser.md).

Bun is an ordinary program of the [Waffle](https://github.com/waffle-computer/kernel) kernel. It has no imports of its own: files, processes, pipes, signals, sockets and waiting all go through the C library, and each process runs in a Web Worker of its own. `Bun.serve` listens on a TCP port of that kernel, and a service worker gives it a URL that a preview can open. Requests to other computers go to the page over a Unix socket, because a browser reaches them only with `fetch`. [What Bun needs from the system](host-abi.md) has the details.

## Engines

A page runs Bun on the `browser` engine. The three engines inside Wasm wait until the kernel can load a program made of two modules, so nothing runs them at present. Their sources and builds are kept, and the measurements below are from when they ran.

| Engine | JavaScript runs on | Uncompressed split-profile total |
| --- | --- | ---: |
| `browser`, default in browsers | The worker's host engine with JIT, V8, SpiderMonkey or JavaScriptCore | 15.5 MiB |
| `quickjs` | QuickJS-ng inside Wasm | 18.1 MiB |
| `jsc` | JavaScriptCore inside Wasm, interpreter only | 49.1 MiB at `587c2c69c`, 49.3 MiB at `3b84f36a3` |
| `spidermonkey`, experimental opt-in | SpiderMonkey inside Wasm, interpreter | 27.0 MiB |

These figures are the uncompressed split-profile sizes for core plus engine module, as the playground reported them in Chrome on 2026-11-23. Shared-group profile builds in that same Chrome run measured 19.1 MiB for QuickJS, 48.0 MiB for JSC, and 28.0 MiB for SpiderMonkey. Over the wire with Brotli compression at `3b84f36a3`, the split-profile downloads are 4.6 MiB for `browser`, 5.3 MiB for `quickjs`, 11.9 MiB for `jsc`, and 6.9 MiB for `spidermonkey`.

## Performance

Measured on 2026-11-11 and 2026-11-12, before the November 23 matrix run, on one Linux PC with an Intel Core i7-14700K, 28 logical CPUs and about 32 GB RAM, using headless Chrome 157.0.8103.38 and Playwright Firefox 157.0. Each duration is the median of three interleaved rounds. The machine was not idle, so treat these numbers as rough.

| Workload | Native Node 26.12.1 | Native Bun 1.4.4 | bun-wasm, browser engine, Chrome | bun-wasm, browser engine, Firefox |
| --- | ---: | ---: | ---: | ---: |
| `next build` on the Next.js 15.5.6 starter | 4.78 s | 5.49 s | 20.22 s | 39.39 s |

On the in-Wasm engines, which run without JIT, the same `next build` medians spanned 69.89 s to 103.06 s, with Firefox JSC passing two of three rounds and failing round 3 with `EIO`. For the Vite 8.3.5 React starter, time from dev command submission through render and clicking the counter from 0 to 1 was 2.64 s in Chrome and 4.26 s in Firefox on the `browser` engine, with paired within-round medians of 4.37x to 5.75x the matching native runs.

This benchmark measured total job time only. Native Next loaded its native SWC addon, the `browser` engine guest ran `@next/swc-wasm-nodejs` on the browser's Wasm engine, and the in-Wasm guests ran that nested Wasm through `wasmi`. Because those compiler paths differ, the measurement does not isolate how much of the timing gap comes from any single layer. We have not timed startup on a phone or measured bun-wasm against WebContainers or other in-browser runtimes.

## Status

Pre-1.0. The package is `bun-wasm`, marked private, installed as a Git dependency, and not published on npm. bun-wasm has no tagged releases.

- Each program caps its linear memory at 1 GiB.
- Each program is single-threaded. `worker_threads` workers run as processes with memory of their own; see [Worker threads](worker-threads.md).
- In a browser, `fetch` calls the page's `fetch` so CORS applies, and guest servers answer through preview URLs. Raw TCP to other computers fails with `ENETUNREACH`, because browsers have no API for it. Unix stream sockets work through `node:net` and `node:http`. Client TLS works over an available bun-wasm TCP socket, while TLS servers, TLS over Unix sockets, arbitrary `Duplex` wrapping and `tls.rootCertificates` are not supported.
- Native addons do not load, nothing starts a native executable in the browser, and `bun install` skips lifecycle scripts.
- No engine is a security boundary. The `browser` engine runs user code in the host worker's global scope.

[Limits](limits.md) gives each hard limit and where it comes from.

## Docs

[Getting started](getting-started.md) · [Embed in a page](guides/embed-in-a-page.md) · [Architecture](concepts/architecture.md) · [Compatibility](compatibility.md) · [Decision records](adr/001-three-engines-behind-one-runtime.md) · [All pages](README.md)

## License and contributing

[MIT](../LICENSE). Upstream and third-party notices live in `crates/bunwasm-runtime/generated/builtins/LICENSE.md` and below `third_party/`, and the package has them all. Read [Development](development.md) before changing code, and [AGENTS.md](../AGENTS.md) if you are an agent. The project takes no GitHub issues. Report security issues through [SECURITY.md](../SECURITY.md).

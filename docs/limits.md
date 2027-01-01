# Limits

Hard limits of the project at this revision: memory, stack, threads, processes, network, filesystem, browsers. Each entry names where the number or behavior comes from. For what runs and what fails on top of these limits, see [Compatibility](compatibility.md).

bun-wasm is pre-1.0 and experimental. The package is private and not on npm. Treat everything below as the current state, not a promise.

## Memory

Each executable can grow its linear memory to [1 GiB](memory-ceiling.md). The browser manages the JavaScript heap and the memories of WebAssembly modules loaded by scripts separately.

## Stack

The programs link with 8 MiB of stack. The browser limits JavaScript recursion independently. See [Stack limits](stack-limits.md).

## Threads

Bun's three programs have one thread each. `node:worker_threads` and Web Workers run each worker as a process of its own ([Worker threads](worker-threads.md)). They can share memory and compiled modules, as Vite 8 and Angular's build need.

A browser hands new shared memory to a thread in its event loop only. A worker that never gets back there has what it was given before, and a small stock of short buffers ([Shared memory](worker-threads.md#shared-memory)).

## Processes

Nothing starts a native executable. `Bun.spawn` and `node:child_process` start the programs of the page's system: `bash`, `ls` and the others that the page serves, and Bun itself, which is `/usr/bin/bun` and `/usr/bin/node` ([What Bun needs from the system](host-abi.md)). Each process runs in a Web Worker of its own.

## Network

| Limit | Behavior | Source |
| --- | --- | --- |
| Cross-origin isolation | The browser page needs `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp`. Without them a page has no shared memory, and the kernel does not start. | [Playground](playground.md#build-and-open) |
| `fetch` | Runs as the page's `fetch`, so CORS applies. `http:` to `localhost` stays in the page. | [Network](network.md) |
| Requests at once | 256 for each program, as in Bun, and the others wait. | same |
| Servers | Every program of the page's system reaches a server at `localhost:<port>`. For people, a page shows it on an origin of its own, which needs a domain for previews, or `*.localhost` on your own computer. | [Preview origins](preview-origins.md) |
| TCP to other computers | Fails with `ENETUNREACH`. Browsers have no API for it. | [TCP](tcp.md) |
| Unix sockets | Stream sockets work between the programs of a page, through `node:net` and `node:http`. | [Unix socket adapter](bun-patches/unix-socket-adapter.md) |
| TLS sockets | Client TLS works over a bun-wasm TCP socket when the host provides TCP. TLS servers, TLS over Unix sockets, arbitrary `Duplex` wrapping and `tls.rootCertificates` are not supported, and an HTTPS upgrade without a caller-supplied TLS connection fails with `ERR_TLS_NOT_SUPPORTED`. | [Node TLS client adapter](bun-patches/node-tls-client.md), [HTTP compatibility](http-compatibility.md) |
| WebSocket | Payloads up to 16 MiB by default. No `permessage-deflate`. | `crates/bunwasm-runtime/src/js/websocket.ts` |

## Filesystem

All programs of a page share one filesystem. The app decides whether the browser keeps it: the playground and the sandbox do, in the origin private file system, and `?mode=memory` keeps nothing. A workspace belongs to one tab at a time.

## Packages and platform

The installer advertises the guest as `linux` on `wasm32`. A package whose optional dependencies need another platform loses those dependencies. A required dependency that needs another platform fails the install. Native addons cannot load.

## Script execution

Next.js in development can lose request data in the browser engine. If a layout suspends while Next resolves metadata, the page can resume without its `AsyncLocalStorage` store and throw E696. There is no workaround. See [browser differences](engine-browser.md#what-is-inherently-different).

## Browsers

The browser gates, including CI, run in Chromium, Firefox and WebKit through Playwright. WebKit through Playwright is not Safari, which no automatic check covers.

Safari 26.6 to 27.2 can hang the whole page when a program calls `releaseLock()` on a stream reader, or ends a `for await` loop over a stream. The browser waits for itself if its garbage collector starts during that call. It is rare, and [repaired in WebKit](https://bugs.webkit.org/show_bug.cgi?id=330031) since November 2026. Bun's loader never calls `releaseLock()` itself.

| Requirement | Reason |
| --- | --- |
| Cross-origin isolation | The kernel and its Workers share memory |
| `script-src` allows `blob:` | The `browser` engine loads each acyclic module from a `blob:` URL |
| Service workers | Previews of servers |
| Module workers | The runtime's Workers and Bun's adapter are ES modules |

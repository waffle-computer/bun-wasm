# Limits

Hard limits of the project at this revision: memory, stack, threads, processes, network, filesystem, browsers. Each entry names where the number or behavior comes from. For what runs and what fails on top of these limits, see [Compatibility](compatibility.md).

bun-wasm is pre-1.0 and experimental. The package is private and not on npm. Treat everything below as the current state, not a promise.

## Memory

Each executable can grow its linear memory to [1 GiB](memory-ceiling.md). The browser manages the JavaScript heap and the memories of WebAssembly modules loaded by scripts separately.

## Stack

The programs link with 8 MiB of stack. The browser limits JavaScript recursion independently. See [Stack limits](stack-limits.md).

## Threads

Each guest is single-threaded. None of the three wasm artifacts uses shared memory. `node:worker_threads` and Web Workers run each worker as a separate guest, so workers do not share linear memory ([Worker threads](worker-threads.md), [Wasm memory views](memory-views.md)). Cross-guest `SharedArrayBuffer` was a remaining failure in the worker-thread census.

## Processes

The host never starts a native executable. `Bun.spawn` and `node:child_process` start other guests that the host registered, such as `/bin/bun` and `/bin/node` ([Host ABI](host-abi.md#processes)). Each process runs in its own worker.

## Network

| Limit | Behavior | Source |
| --- | --- | --- |
| Cross-origin isolation | The browser page needs `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp`. Without them a page has no shared memory, and Waffle does not start. | [Playground](playground.md#build-and-open) |
| `fetch` | Runs as the page's `fetch`, so CORS applies. | same |
| Servers | A guest server is reachable through the service worker's `/__preview/<port>/` route, or from inside the same worker. | same |
| Raw outbound TCP in a browser | Fails with `ENOTSUP`. Browsers have no raw TCP API. | [TCP on the host ABI](tcp.md) |
| Loopback pipes in a browser | Queue up to 1 MiB per direction. | same |
| Unix sockets | Waffle-backed Unix stream sockets work in the browser through `node:net` and `node:http`. | [Unix socket adapter](bun-patches/unix-socket-adapter.md) |
| TLS sockets | Client TLS works over a bun-wasm TCP socket when the host provides TCP. TLS servers, TLS over Unix sockets, arbitrary `Duplex` wrapping and `tls.rootCertificates` are not supported, and an HTTPS upgrade without a caller-supplied TLS connection fails with `ERR_TLS_NOT_SUPPORTED`. | [Node TLS client adapter](bun-patches/node-tls-client.md), [HTTP compatibility](http-compatibility.md) |
| WebSocket | Payloads up to 16 MiB by default. No `permessage-deflate`. | [TCP](tcp.md) |

## Filesystem

All programs of a page share one filesystem. The app decides whether the browser keeps it: the playground and the sandbox do, in the origin private file system, and `?mode=memory` keeps nothing. A workspace belongs to one tab at a time.

## Packages and platform

The installer advertises the guest as `linux` on `wasm32`. A package whose optional dependencies need another platform loses those dependencies. A required dependency that needs another platform fails the install. Native addons cannot load.

## Script execution

Next.js in development can lose request data in the browser engine. If a layout suspends while Next resolves metadata, the page can resume without its `AsyncLocalStorage` store and throw E696. There is no workaround. See [browser differences](engine-browser.md#what-is-inherently-different).

## Browsers

The browser gates, including CI, run in Chromium, Firefox and WebKit through Playwright. WebKit through Playwright is not Safari. Safari on an iPhone simulator has a small check of its own that isn't part of CI ([Sandbox deployment](sandbox-deployment.md)).

| Requirement | Reason |
| --- | --- |
| Cross-origin isolation | Shared memory for `Atomics.wait` sleeps and the network bridge |
| `script-src` allows `blob:` | The `browser` engine loads each acyclic module from a `blob:` URL |
| Service workers | Server previews |
| Module workers | Waffle runs each process in a Worker |

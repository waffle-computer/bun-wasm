# Limits

Hard limits of the project at this revision: memory, stack, threads, processes, network, filesystem, browsers. Each entry names where the number or behavior comes from. For what runs and what fails on top of these limits, see [Compatibility](compatibility.md).

bun-wasm is pre-1.0 and experimental. The package is private and not on npm. Treat everything below as the current state, not a promise.

## Memory

The rows about JSC and shared groups are for the engines inside Wasm, which nothing runs at the moment ([Compatibility](compatibility.md#engines)). In a page your objects live in the browser's own JavaScript engine, with its limits.

| Limit | Value | Source |
| --- | --- | --- |
| Linear memory of one guest | 1 GiB maximum (`--max-memory=1073741824`) | `crates/bunwasm-cli/max-memory.txt`, the one source for every link, admission check and JSC's heap sizing. A maximum is not memory a device can supply. See [Memory ceiling](memory-ceiling.md). |
| Address space of one shared-group memory | 2 GiB maximum (`--max-memory=2147483648` on a shared-group core and side) | `crates/bunwasm-cli/group-address-space.txt`. Its members together hold at most the 1 GiB above; shared memories and buffers use the rest. See [Memory ceiling](memory-ceiling.md). |
| Typed arrays live at once on JSC | About 485 MiB before `RangeError: Out of memory`, measured at the earlier 512 MiB maximum | [JavaScriptCore for wasm32-wasip1](jsc-build.md) |
| Small live objects on JSC | About 3 million (QuickJS: about 4 million) | same |
| Heap exhaustion on JSC | The process aborts instead of throwing | same |

A package install that needs more than the maximum fails with `memory allocation of N bytes failed`. Prisma 6.17.1 failed this way at the earlier 512 MiB maximum in the app matrix snapshot.

## Stack

Deep recursion must reach the engine's own stack guard, which throws a catchable `RangeError`. A host stack overflow is a wasm trap. A trap ends the program, and no JavaScript `catch` runs.

| Host | Stack |
| --- | --- |
| Safari and WebKit on Apple platforms | 512 KiB for a worker thread, the smallest host |
| V8 in Chromium and Node | The engine's stack limit |

JSC leaves some deep-nesting paths unguarded: its parser, regular-expression compiler, `Array.prototype.flat`, `JSON.parse` revivers and trap-less Proxy chains still trap when nested deeply. [Stack overflow in wasm](stack-limits.md) has the measured depths per engine and host.

## Threads

Bun's three programs have one thread each. `node:worker_threads` and Web Workers run each worker as a process with memory of its own ([Worker threads](worker-threads.md)). A `SharedArrayBuffer`, a shared `WebAssembly.Memory` or a `WebAssembly.Module` can't go to another worker: `postMessage` throws `DataCloneError`.

So a tool that shares memory with its workers doesn't run:

- **Vite 8.** Its bundler Rolldown starts its threads that way and ends with `OS can't spawn worker thread`. Vite 7 works.
- **Angular's build.** Its worker pool sends each worker a `SharedArrayBuffer`, and `ng serve` ends with `The object cannot be cloned`.
- **esbuild's `transformSync`** when it uses a worker.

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

## Engines

| Engine | Limit |
| --- | --- |
| JSC, not run at the moment | No JIT. English is the only `Intl` locale with data. Other locales fall back to root. |
| `browser` | User code shares the worker's global object with the host glue. Isolation is not a goal. See [The browser engine](engine-browser.md). |

No engine is a security boundary. Do not run untrusted code on the assumption that the guest contains it.

## Browsers

The browser gates, including CI, run in Chromium, Firefox and WebKit through Playwright. WebKit through Playwright is not Safari, which no automatic check covers.

| Requirement | Reason |
| --- | --- |
| Cross-origin isolation | The kernel and its Workers share memory |
| `script-src` allows `blob:` | The `browser` engine loads each acyclic module from a `blob:` URL |
| Service workers | Previews of servers |
| Module workers | The runtime's Workers and Bun's adapter are ES modules |

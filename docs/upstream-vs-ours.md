# Which parts come from Bun?

The port builds Bun's Rust sources at [bun-v1.4.5](https://github.com/oven-sh/bun/tree/a7733435cf40429e3b35c36072769df2052b80f1). [Source sync](../scripts/sync-bun.sh) applies the patches under `patches/bun/`, fetches Bun's dependencies and runs its code generator.

| Area | From Bun | Local responsibility |
| --- | --- | --- |
| Compilation | Parser, printer, transpiler and bundler | Select loaders, collect import locations, generate registration records, preserve source maps and insert async context hooks. |
| Resolution | Resolver, path handling, package metadata | Connect the resolver to the process filesystem and invalidate its caches on edits. |
| Package management | `bun_install`, workspace filters and script runners | Dispatch package commands to `bun-pm.wasm`, unpack archives and connect downloads to the page. |
| Lint and format | Rule registry, parsers, semantic analysis and formatting | `bun-tools.wasm` runs the tools in a single process. The linter uses WebKit's Yarr and Bun's number conversions. |
| Builtins | [Selected JavaScript factories](bun-builtins.md), semver and native libraries | Load factories in the Worker, implement their native hooks and supply browser bindings. |
| Runtime | Bun's API contracts and fixtures | The CLI, event loop, module loader, test runner and remaining runtime modules live here. Waffle supplies processes, file descriptors, sockets and signals. |

## Where to make a change

Check the [patch ledger](bun-patches.md) and the upstream implementation first. If the missing behavior is an OS operation, implement it in Waffle. For a Bun-specific feature, use the upstream implementation where it can run in the guest. Keep browser objects in the Worker and exchange plain data with Rust through the [browser bridge](engine-browser.md).

The [semver facade](bun-jsc-backend.md) covers only the values and call frames that Bun's semver implementation needs. It cannot run the rest of Bun's native binding layer. Native addons and APIs that inspect internal JavaScript heap state have no general browser equivalent.

Use a native Bun control and a [browser fixture](development.md#run-the-tests) to verify behavior. For changes to startup, compilation or installation, compare the same projects and input files, measure cold and warm runs separately and report the change in each delivered program's size.

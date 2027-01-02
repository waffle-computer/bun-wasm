# The package

The root of this repository is the package `bun-wasm`. It adds Bun to a [Waffle](https://github.com/waffle-computer/kernel) runtime that your page owns, and never makes one of its own. [Embed bun-wasm in a page](guides/embed-in-a-page.md) shows how to use it. This page says what each export is.

It is a Git dependency. For a browser and for Bun the exports are TypeScript sources. Trust the package, so that its `prepare` script can write the same exports as JavaScript for Node.

| Export | What it is |
| --- | --- |
| `bun-wasm` | `installBun`, its asset error, and `PUBLISHED_PROGRAMS` |
| `bun-wasm/adapter` | The JavaScript that the kernel loads beside Bun. Bundle it into one file and give its address to `installBun` |
| `bun-wasm/preview-origins` | What a site needs to show each server on an origin of its own ([Preview origins](preview-origins.md)) |

The Wasm files are not in the package. The licenses of the code that others wrote and that is in them are, below `third_party/` and in `crates/bunwasm-runtime/generated/builtins/LICENSE.md`.

## `installBun(runtime, options)`

It registers three programs with the kernel. Without `preload`, nothing is downloaded before somebody starts one of them.

| Program | What runs it |
| --- | --- |
| `/usr/bin/bun`, with the names `bunx`, `node` and `nodejs` | Every command |
| `/usr/lib/bun/bun-pm` | Bun, for `bun install` and the other package commands |
| `/usr/lib/bun/bun-tools` | Bun, for `bun lint`, `bun fmt` and `bun check` |

| Option | Meaning |
| --- | --- |
| `adapter` | Where the page serves `bun-wasm/adapter` as one file |
| `binDir` | Absolute directory for `bun`, `bunx`, `node` and `nodejs`. It defaults to `/usr/bin`. Include the chosen directory in the guest's `PATH`. The two companion programs stay in `/usr/lib/bun` |
| `programs` | The Wasm files, see below. Without it, the ones that were published with this version |
| `preload` | `true` loads Bun itself as soon as the system runs, so that the first command doesn't wait for it. The other two programs still come when they are needed |
| `fetch` | Sends the requests to other computers in place of the page's `fetch` |
| `rewritePackageUrl` | Leads the requests of the package manager elsewhere |

It resolves when programs can be started. If one of the names belongs to another program it rejects with `ProgramConflictError` from `waffle/programs`, and nothing stays installed. `remove()` of the answer takes the programs away. It waits for running programs to finish before closing the fetch service.

## Files and their hashes

Each entry of `programs` has a `source` and a `prepared`:

- **`source`** is a function that answers with the bytes, or `{ url, sha256, bytes, prepared? }`. A file with an address may be compressed with gzip. Its size and its SHA-256, both of the Wasm itself, are checked before it is compiled, and reading stops as soon as it is longer than it says. What doesn't match is a `BunWasmAssetError`.
- **`prepared`** is the `.prepared.json` that a build writes beside the file. It says how the kernel has to load the program. Without it each page finds that out itself at the first start, which takes seconds.

The files, the adapter and the runtime have to come from one commit. [Publish Bun's programs](program-publishing.md) says how ours get to their address.

## Tests of the package

```sh
bun run check
bun test ./tests/package/*.test.ts
bun run build
```

`tests/package/` packs the package, installs it into an empty project and builds that with Vite, Bun and Node. `install-bun.test.ts` there covers `installBun` itself. With real programs it is what the [test pages](engine-browser.md#tests), the playground and the sandbox start with.

# bun-wasm

Bun v1.4.5's Rust toolchain compiled to `wasm32-wasip1`, paired with a Bun-compatible runtime so `bun install`, `bun run`, `bun test`, `bun build`, `bun check` and `Bun.serve` run inside a browser tab with no server behind them.

## Try it

- [Sandbox](https://bun.waffleos.dev/) runs Next.js, Nuxt, SvelteKit, Astro, Vite and eight more starters in your tab. Pick one, install it and edit live.
- [Playground](https://bun.waffleos.dev/playground/) opens an editor, a terminal and one-click Bun API demos with a live server preview. Press Run.

```console
user@bun:~$ bun -e 'console.log(2 ** 10)'
1024
user@bun:~$ bun run 'index.ts'
Hello, world.
Hello, Bun!
Hello, WebAssembly.
```

Next.js in development can lose request data in the browser engine. If a layout suspends while Next resolves metadata, the page can resume without its `AsyncLocalStorage` store and throw E696. There is no workaround. See [Compatibility](docs/compatibility.md).

## Embed it

bun-wasm registers `bun`, `bunx`, `node` and `nodejs` on a [Waffle](https://github.com/waffle-computer/kernel) runtime that your page owns, and downloads Bun when a program first needs it. Scripts run on the browser's own JavaScript engine. See [Embed bun-wasm in a page](docs/guides/embed-in-a-page.md).

## Links

- [Project overview](docs/project-overview.md) and [Upstream vs. ours](docs/upstream-vs-ours.md) cover architecture, upstream Bun reuse and status.
- [Getting started](docs/getting-started.md)
- [All documentation](docs/README.md)
- [Development](docs/development.md)
- [MIT license](LICENSE)

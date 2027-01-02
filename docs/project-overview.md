# Project overview

Bun runs in a Waffle process in a browser tab. The process has its own Worker. The browser executes JavaScript, including the runtime modules and user code. Waffle owns the filesystem, processes, pipes and sockets.

![The sandbox: the project's files and src/App.vue on the left, the running Vue page with a counter on the right, and Vite's output in the terminal below](assets/sandbox.png)

| Program | When it runs |
| --- | --- |
| `bun-browser.wasm` | The command line, module loader, transpiler and bundler handle `run`, `test`, `build` and `-e`. |
| `bun-pm.wasm` | Package commands such as `install`, `add` and `update` use Bun's installer. |
| `bun-tools.wasm` | `lint`, `fmt` and `check` load the tools on demand. |

[Getting started](getting-started.md) shows how to run a program. [Architecture](concepts/architecture.md) shows how the Worker calls the guest and how the page reaches a server.

## Known limitation

Next.js in development can lose request data in the browser engine. If a layout suspends while Next resolves metadata, the page can resume without its `AsyncLocalStorage` store and throw E696. There is no workaround.

See [Compatibility](compatibility.md) for the current tests and [Limits](limits.md) for differences from a native installation.

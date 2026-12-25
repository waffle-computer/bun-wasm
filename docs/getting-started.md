# Getting started

In this tutorial we run, test, bundle and serve TypeScript inside a browser tab, then start the same page on your own computer. The first half needs Chromium, Firefox or Safari, the browsers the project is tested in. The second half needs git, [Bun](https://bun.sh) and GitHub's `gh`. We recorded the output below in headless Chromium.

## Open the playground

Open <https://bun.waffleos.dev/playground/>. The header shows `Bun ready` as soon as you can run something. Press **Run**.

The terminal on the right prints the program's output:

```console
~ $ bun run /home/user/index.ts
Hello, world.
Hello, Bun!
Hello, WebAssembly.
Bun version: 1.4.5
argv: []
cwd: /home/user
```

![The playground: a TypeScript file in the editor on the left, and the terminal on the right with the program's greetings and Bun version 1.4.5](assets/playground.png)

Bun's transpiler turned `index.ts` into JavaScript, and the browser's own engine ran it. Nothing left your browser.

## Use the terminal

The terminal runs `bash`. Click it and type each command.

Print the version:

```console
~ $ bun --version
1.4.5
```

Evaluate an expression:

```console
~ $ bun -e 'console.log(2 ** 10)'
1024
```

Run the example's tests. The commit hash after the version can differ.

```console
~ $ bun test
bun test v1.4.5 (c3a43e28c)

math.test.ts:
✓ fib > small numbers [3.17ms]
✓ fib > fib(10) = 55
✓ fib > fib(20) = 6765
✓ mean
✓ mocks and async [3.44ms]

 5 pass
 0 fail
 6 expect() calls
Ran 5 tests across 1 file. [58.00ms]
```

Bundle `index.ts` with Bun's bundler and run the result:

```console
~ $ bun build index.ts --outfile out.js
Bundled 1 module in 122ms

  out.js  362 bytes  (entry point)

~ $ bun run out.js
Hello, world.
Hello, Bun!
Hello, WebAssembly.
Bun version: 1.4.5
argv: []
cwd: /home/user
```

## Run a server and a client in one tab

Write a file that starts `Bun.serve` and fetches from it:

```console
~ $ echo 'const server = Bun.serve({ port: 3000, fetch: () => new Response("hello from Bun.serve") });' > hello.ts
~ $ echo 'console.log(await (await fetch("http://localhost:3000")).text());' >> hello.ts
~ $ echo 'server.stop();' >> hello.ts
~ $ bun run hello.ts
hello from Bun.serve
```

The server listens on a port of the system inside the page, and any program there can reach it. To see one yourself, press **Bun.serve** above the editor. It starts `serve.ts`, and the page shows the server above the terminal. The line `[preview]` in the terminal is a link to it as well:

```console
~ $ bun run serve.ts
Bun.serve is listening on http://localhost:3000/
[preview] localhost:3000 Ctrl-C stops the server
```

The link works while the server runs and the playground is open.

## Query SQLite

The example `sqlite.ts` uses `bun:sqlite`:

```console
~ $ bun run sqlite.ts
┌───┬────┬─────────────────────────────┬──────┐
│   │ id │ title                       │ done │
├───┼────┼─────────────────────────────┼──────┤
│ 0 │ 1  │ compile Bun to wasm         │ 1    │
│ 1 │ 2  │ run bun:sqlite in a browser │ 1    │
│ 2 │ 3  │ ship it                     │ 0    │
└───┴────┴─────────────────────────────┴──────┘
1 open todo(s)
```

## Start a Vue app

Open <https://bun.waffleos.dev/>. This is the sandbox. It writes a small Vue project into its files, runs `bun install`, which gets the packages from npm, and then `bun run dev`. Vite compiles the app in your browser. The status line says `dev server ready` when the preview is up.

![The sandbox: the project's files and src/App.vue on the left, the running Vue page with a counter on the right, and Vite's output in the terminal below](assets/sandbox.png)

Press the button in the preview, then change the heading in `src/App.vue`. The page shows the new text and keeps the count, because Vite replaces only the component.

The list above the editor has more templates, among them Next.js, Nuxt, SvelteKit and Astro. Five of them don't work yet ([Compatibility](compatibility.md) names them).

## Run the playground on your computer

The playground is a page of plain files, built from `web/`. It needs Bun's programs, which are WebAssembly. Building them takes a Rust toolchain, so take those that CI has built. Choose a successful run on `main` with the job "Bun's programs" from the [list of runs](https://github.com/waffle-computer/bun-wasm/actions/workflows/ci.yml?query=branch%3Amain+is%3Asuccess). Its number is the last part of its address. GitHub keeps the files for 30 days, and `gh` has to be signed in to get them.

```sh
git clone https://github.com/waffle-computer/bun-wasm
cd bun-wasm
run=123456789
git checkout $(gh run view $run --json headSha --jq .headSha)
gh run download $run --name browser-program --dir dist
bun scripts/base-programs.ts dist/programs
cd web
bun install
bun run build
bun run preview
```

`scripts/base-programs.ts` downloads the programs of the system, such as `bash` and `ls`. The last command prints the address. Open it:

```console
serving /path/to/bun-wasm/web/dist at http://127.0.0.1:4173/ (cross-origin isolated)
```

The page behaves like the public one. [Development](development.md) builds Bun's programs from source, and [The playground](playground.md) has the settings of the page.

## Where to go next

- [Compatibility](compatibility.md) lists which apps and commands work.
- [Limits](limits.md) lists what a browser tab cannot do.
- [Embed bun-wasm in a page](guides/embed-in-a-page.md) adds Bun to your own app.
- [Architecture](concepts/architecture.md) explains how the pieces fit.

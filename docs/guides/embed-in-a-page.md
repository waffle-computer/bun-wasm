# Embed bun-wasm in a page

A page with a [Waffle](https://github.com/waffle-computer/kernel) runtime gets Bun with one call to `installBun`. After it `bun`, `bunx`, `node` and `nodejs` are programs in `/usr/bin`, for a shell and for every other program of the system.

> **Early API.** The interface of this package and that of Waffle still change. Look at this page again when you move either pin.

## Install the package

bun-wasm is not on npm. Pin it to a commit, and take the version of the runtime that this commit has in its own `package.json`:

```json
{
	"dependencies": {
		"bun-wasm": "github:waffle-computer/bun-wasm#<commit>",
		"@waffle-os/runtime": "<version>",
		"waffle": "npm:@waffle-os/runtime@<version>"
	},
	"trustedDependencies": ["bun-wasm"]
}
```

bun-wasm names the runtime `waffle`. Both names have to lead to one copy, so use the same version.

Both packages give TypeScript their sources. `tsc` needs `ES2024`, `DOM`, `DOM.Iterable` and `WebWorker` in `lib` for them, and `allowImportingTsExtensions`.

## Serve the files

Your site serves three kinds of files:

- **The runtime's own files**, from the root of the site: its Workers, `/wafflify.wasm` and the programs of the system below `/programs/`. [Waffle's list](https://github.com/waffle-computer/kernel/blob/main/docs/status.md#files-the-app-has-to-serve) names each with its source.
- **Bun's adapter**, the JavaScript that runs beside Bun. Bundle it into one file:

  ```sh
  echo 'import "bun-wasm/adapter";' > bun-adapter.ts
  bun build bun-adapter.ts --target browser --format esm --minify --outfile public/bun-adapter.js
  ```

- **Bun itself**, unless you use the published files.

`scripts/runtime-files.ts` in this repository writes the first two for our own pages.

Waffle needs a page that is isolated from other origins. Send these headers with it and with the files above:

```
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: require-corp
```

### The runner needs a policy

The JavaScript of a package runs in the Worker of `runner.js`. A script can always write `import()`, so without a policy it can read what your site answers to the visitor, login included, and send it elsewhere. Only your server can prevent that. Send this header with `/runner.js`, and with no other file:

```http
Content-Security-Policy: script-src https://example.com/bun-adapter.js blob: 'unsafe-eval' 'wasm-unsafe-eval'; connect-src 'none'
```

- **Put the full address of your adapter in place of `https://example.com/bun-adapter.js`.** If your bundler has split it into several files, name each of them, with spaces between them. `'self'` isn't enough: a script could then load every module of your site.
- **Leave the rest as it is.** Bun needs it for modules, `eval` and Wasm. Its own requests don't go through this Worker, so `fetch` in a program works as before.
- **Look at the answer of your server**, not only at its settings: `curl -I https://example.com/runner.js`.

If the address is wrong, Bun doesn't start, see [Troubleshooting](../troubleshooting.md#bun-doesnt-start-and-the-shell-says-126). Waffle's [adapter guide](https://github.com/waffle-computer/kernel/blob/main/docs/guides/program-adapters.md#send-this-header-with-the-runner) explains each part. For our own pages `scripts/runner-policy.ts` writes the header.

## Install Bun

```ts
import { createRuntime } from "@waffle-os/runtime";
import { installBun } from "bun-wasm";

const runtime = createRuntime();
const installation = await installBun(runtime, { adapter: "/bun-adapter.js" });
```

This takes the files that were published with your version of the package. Nothing is downloaded before somebody starts Bun, and then the file is checked against its size and its SHA-256. If one of the four names already belongs to another program, `installBun` rejects with `ProgramConflictError` from `waffle/programs` and installs nothing.

`installation.remove()` takes the programs away. It waits for running programs to finish before closing the fetch service.

A shell needs no further setup:

```ts
const { stdout } = await runtime.run("/bin/sh", ["-c", "echo 'console.log(6 * 7)' > a.ts && bun a.ts"]);
```

## Run a command

```ts
await runtime.filesystem.writeFile("/index.ts", "const n: number = 42;\nconsole.log(n);\n");
const { exit, stdout } = await runtime.run("/usr/bin/bun", ["/index.ts"]);
console.log(exit?.status, new TextDecoder().decode(stdout.bytes)); // 0 "42\n"
```

`run` waits until Bun and all that it started have ended. For a server, `runtime.spawn` takes the same arguments and answers at once. Both, terminals and previews of servers belong to Waffle, and work for Bun as for any other program.

## Requests to other computers

A browser reaches other computers only with `fetch`, so the page sends Bun's requests with its own. The browser's rules for other origins hold for them.

- **`fetch`** in the options replaces the page's `fetch`, for example to send requests through a server of yours.
- **`rewritePackageUrl`** leads the requests of the package manager elsewhere.

`http:` to `localhost` never leaves the page. It reaches the servers that run in it. [Network](../network.md) has the details.

## Telemetry of Next.js

Next.js sends usage data to its makers unless `NEXT_TELEMETRY_DISABLED` is set. Bun sets it to `1` for itself and for what it starts, because nobody asked the visitors of your page. If you give the variable in `env`, yours counts.

## Host Bun yourself

Build the programs from the commit that you have pinned:

```sh
source env.sh
scripts/sync-bun.sh
scripts/build-bun-browser.sh
scripts/build-bun-pm.sh
```

Each build writes `dist/<name>.wasm` and `dist/<name>.prepared.json`. The second file says how the first was prepared for the kernel. Without it every page has to do that itself at the first start, so give it along:

```ts
const program = async (name: string) => ({
	source: async () => new Uint8Array(await (await fetch(`/bun/${name}.wasm`)).arrayBuffer()),
	prepared: await (await fetch(`/bun/${name}.prepared.json`)).json(),
});

await installBun(runtime, {
	adapter: "/bun-adapter.js",
	programs: { bun: await program("bun-browser"), packageManager: await program("bun-pm") },
});
```

- **`bun`** runs scripts, servers and tests.
- **`packageManager`** is what `bun install`, `bun add` and the other package commands start.
- **`tools`** is what `bun lint`, `bun fmt` and `bun check` start (`scripts/build-bun-tools.sh`). Without it they say that it is missing.

`source` can also be `{ url, sha256, bytes }`, with the size and hash of the uncompressed file. Then it is checked. [Publish Bun's programs](../program-publishing.md) describes how our own files get to their address.

## Engines

Your code runs in the browser Worker. See [JavaScript execution](../engine-browser.md).

## If it fails

Look up the error in [Troubleshooting](../troubleshooting.md).

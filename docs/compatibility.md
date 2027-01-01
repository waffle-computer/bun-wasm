# Compatibility

The [sandbox cases](../tests/browser/sandbox/) install projects from npm, start their development servers and edit them in a browser. The [fixture runner](development.md#run-the-tests) compares program output and exit status in Chromium, Firefox and WebKit.

The cases of `tests/browser/sandbox/` install real projects from npm in the built sandbox, start their dev servers, and change them while they run. Two of the 15 templates are skipped there, each with its reason:

| Template | Why |
| --- | --- |
| `solidstart` | Its updates come from a second port of the server, which its preview can't reach |
| `qwik` | Its page is empty after a click, with Bun on Linux too |

## Next.js development

Next.js in development can lose request data in the browser engine. If a layout suspends while Next resolves metadata, the page can resume without its `AsyncLocalStorage` store and throw E696. There is no workaround. The [captured case](bun-patches/next-metadata-context.md) shows where the request store disappears.

## Bun commands

`crates/bunwasm-cli/src/main.rs` dispatches these commands.

| Command | Status |
| --- | --- |
| `bun run <file>`, `bun <file>`, `bun run <script>` | Supported. Bun's transpiler loads TypeScript, TSX, JSX and TOML. |
| `bun -e <code>`, `bun -p <code>` | Supported. |
| `bun test` | Supported. See [Bun upstream test suite](#bun-upstream-test-suite). |
| `bun build`, `Bun.build` | Supported through Bun's bundler. |
| `bun install`, `bun i`, `bun ci`, `bun add`, `bun remove`, `bun update`, `bun x`, `bun pm`, `bun why`, `bun outdated`, `bun link`, `bun unlink`, `bun dedupe`, `bun prune`, `bun patch` | Supported via lazy `bun-pm.wasm` when the host supplies network access (`bun patch --commit` and `bun patch-commit` require a guest `git` executable on `PATH`). See [Installing npm packages](install.md). |
| `bun lint`, `bun fmt`, `bun check` | Supported. They run single-threaded in `bun-tools.wasm`, a separate guest loaded on first use. `bun check` runs Bun's TypeScript type checker. Without `bun-tools.wasm`, these commands exit 1. |
| `bun exec <script>`, `Bun.$` | Supported. Both run through `bash` if the system has it, otherwise through `/bin/sh`. |
| `bun init` | Supported for the blank and minimal templates. With no template picker, it always takes Blank; `--react` is not supported. |
| `bun create <template>` | Supported for npm `create-<template>` packages such as `bun create vite`. GitHub and local templates are not supported. |
| `bun repl` | Supported, in a terminal and for piped input. The Tab key completes nothing. |
| `bun upgrade`, `publish`, `info`, `audit`, `completions`, `getcompletes`, `discord`, `deploy`, `cloud`, `config`, `use`, `auth`, `login`, `logout` | Not supported. Each prints `error: bun <command> is not supported in bun-wasm` and exits 1. |

## Browser differences

See [JavaScript execution](engine-browser.md#what-is-inherently-different) for differences in promise inspection, module loading, stack traces, time zones and streams. The [browser-specific exceptions](../tests/browser/differences.ts) identify cases that need different expectations. Skips do not count as passes.

Two small differences of standard input and the prompts:

- When a loop `for await (const line of console)` ends early, the next one gets the whole last line. Bun loses the part
  that it has already read ([console lines](bun-patches/console-lines.md)).
- `alert`, `confirm` and `prompt` are not enumerable on `globalThis` ([prompts](bun-patches/web-prompts.md)).

## Bun upstream test suite

[Previous Bun suite results](bun-test-suite/README.md) and [project runs](app-matrix/README.md) describe earlier releases. They do not measure the current browser build.

## Node and Web APIs

Each area below has its own reference page with supported behavior and known gaps:

- [`node:net`, `Bun.connect`, `Bun.listen`, WebSocket](tcp.md)
- [`node:http` and upgrades](http-compatibility.md)
- [`node:worker_threads`](worker-threads.md)
- [Web Crypto and Node key APIs](crypto.md)
- [Data parsers and glob](parsers-glob.md)
- [Bun's generated JavaScript builtins](bun-builtins.md)
- [Installing npm packages](install.md)

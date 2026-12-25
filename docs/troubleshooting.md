# Troubleshooting

Each entry gives the symptom, the cause, and the fix. Limits that no fix removes are in [Limits](limits.md).

## The page says that it is not isolated, or no program starts

The kernel shares memory between its Workers, and a browser allows that only in a page that is isolated from other origins. Serve the page and its files with both headers:

```
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: require-corp
```

In the browser console, `crossOriginIsolated` must be `true`. `bun run preview` in `web/` and `sandbox/` sends them already.

## `fetch` fails with "Failed to fetch" or "Load failed"

`fetch` runs as the page's own `fetch`, so the browser applies CORS. The target server must send `Access-Control-Allow-Origin`. To read custom response headers it must also send `Access-Control-Expose-Headers`. Chromium reports "Failed to fetch". Safari reports "Load failed".

## The browser blocks module loading

The `browser` engine creates a `blob:` URL for each module. If the page sets a Content-Security-Policy, its `script-src` must allow `blob:`, next to the Wasm and eval permissions the policy already grants.

## `wasmtime run dist/bun.wasm` fails to instantiate

`bun.wasm` imports the `runtime_proc` process functions, which plain Wasmtime does not provide. Run it through the launcher, which does:

```sh
"$CARGO_TARGET_DIR/release/bun-wasm" --wasm "$PWD/dist/bun.wasm" --dir "$PWD::/" --env PWD=/ -- run /index.ts
```

## "This workspace is open in another tab"

A workspace belongs to one tab at a time. The second tab waits and opens it when the first one closes. With `?mode=memory` a tab has files of its own, which are gone after a reload.

## `error: bun upgrade is not supported in bun-wasm`

The command exists in native Bun and not here. [Compatibility](compatibility.md#bun-commands) lists every unsupported command.

## `2>&1`, `|` or `head` reach the program as arguments

The playground terminal runs a small shell, not bash. It supports `;`, `&&`, `>` and `>>` and the builtins `ls cat echo cd pwd mkdir rm mv touch edit clear history help`. It has no pipes and no `2>&1` ([Playground](playground.md#how-it-works)).

## The engine picker says QuickJS or JSC is missing

The playground build gzips each wasm it finds in `dist/` and succeeds without the others. That engine then reports its guest as missing. Build it with the script in the [engine table](playground.md#engines), or set its override variable (`BUN_WASM`, `JSC_WASM`, `BUN_BROWSER_WASM`) when you run `bun run build` in `web/`.

## `installBun` rejects

| Error | Cause | Fix |
| --- | --- | --- |
| `BunNameTakenError`, code `BUN_NAME_TAKEN` | `/usr/bin/bunx`, `node` or `nodejs` is another program already. `path` says which. The installer never overwrites it. | Remove that program, or don't install Bun beside it. |
| `BunWasmAssetError`, "No programs were published with this version" | `programs` is missing, and this version of the package has no published files. | [Build them](guides/embed-in-a-page.md#host-bun-yourself) and give them in `programs`. |

## `bun` ends at once, or its first start says that a file is missing

The runtime loads its Workers, `/wafflify.wasm` and the programs of the system from the root of the site, and Bun's adapter from the address that you gave to `installBun`. Look in the browser's network panel for a file that was not found. [Embed bun-wasm in a page](guides/embed-in-a-page.md#serve-the-files) lists them.

## A deep recursion ends the program with a wasm trap

A host stack overflow traps, and no `catch` runs. Safari gives workers a 512 KiB stack, so it hits this first. [Stack overflow in wasm](stack-limits.md) has the guarded and unguarded paths per engine.

## `bun install` fails with `memory allocation of N bytes failed`

The guest is capped at 512 MiB. Some packages need more during install, for example Prisma 6.17.1. No flag raises the cap ([Limits](limits.md#memory)).

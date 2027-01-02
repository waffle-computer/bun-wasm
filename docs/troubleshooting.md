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

## "This workspace is open in another tab"

A workspace belongs to one tab at a time. The second tab waits and opens it when the first one closes. With `?mode=memory` a tab has files of its own, which are gone after a reload.

## `error: bun upgrade is not supported in bun-wasm`

The command exists in native Bun and not here. [Compatibility](compatibility.md#bun-commands) lists every unsupported command.

## `installBun` rejects

| Error | Cause | Fix |
| --- | --- | --- |
| `BunNameTakenError`, code `BUN_NAME_TAKEN` | `/usr/bin/bunx`, `node` or `nodejs` is another program already. `path` says which. The installer never overwrites it. | Remove that program, or don't install Bun beside it. |
| `BunWasmAssetError`, "No programs were published with this version" | `programs` is missing, and this version of the package has no published files. | [Build them](guides/embed-in-a-page.md#host-bun-yourself) and give them in `programs`. |

## `bun` ends at once, or its first start says that a file is missing

The runtime loads its Workers, `/wafflify.wasm` and the programs of the system from the root of the site, and Bun's adapter from the address that you gave to `installBun`. Look in the browser's network panel for a file that was not found. [Embed bun-wasm in a page](guides/embed-in-a-page.md#serve-the-files) lists them.

## Bun doesn't start, and the shell says 126

The runner couldn't load Bun's adapter. Either the file isn't at the address that you gave to `installBun`, or the policy that your server sends with `/runner.js` names another address. The browser's console says which, and the option `onError` of `createRuntime()` hears of it too. The policy needs the full address, with the same host and port as in the page. [Embed bun-wasm in a page](guides/embed-in-a-page.md#the-runner-needs-a-policy) has it.

## A deep recursion ends the program with a wasm trap

A host stack overflow traps, and no `catch` runs. Safari gives workers a 512 KiB stack, so it hits this first. [Stack overflow in wasm](stack-limits.md) has the guarded and unguarded paths per engine.

## `bun install` fails with `memory allocation of N bytes failed`

A process has at most 1 GiB. Some packages need more during install. No flag raises the cap ([Limits](limits.md#memory)).

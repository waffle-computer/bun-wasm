# The browser engine (`bun-browser.wasm`)

The browser engine runs user code and the runtime's JS polyfills (`crates/bunwasm-runtime/src/js/*.js`) directly on the host JS engine, in the same Web Worker as the wasm. The wasm keeps the parts that are Bun proper and don't depend on a JS engine:

- argument parsing and `bun test` / `bun -e` entry selection;
- module resolution (tsconfig paths, package.json `exports`, node_modules);
- Bun's transpiler (TS/JSX → JS, with source maps) and `bun build`;
- `bun:sqlite`, hashing and compression;
- the WASI file system and stdout/stderr buffering.

Isolation isn't a goal: user code shares the worker's global object with the host glue.

Build the executable with `scripts/build-bun-browser.sh`. Waffle starts `web/src/program-adapter.ts` in the process Worker. The adapter calls `web/src/engine-host.js` after the guest returns from startup.

## The Worker and the guest

The Worker keeps live JavaScript values such as functions, promises and namespaces. The Rust functions in `crates/bunwasm-runtime/src/engine_host.rs` exchange plain data with the Worker.

### Exports

| export | |
|---|---|
| `bunwasm_ready() -> i32` | 1 after `_start` set up a host-engine run |
| `bunwasm_describe() -> i32` | result: `{natives: [names], constants: {...}, entry: {kind, main, args}}` |
| `bunwasm_alloc(len) -> ptr` | scratch buffer for call arguments |
| `bunwasm_call(index, ptr, len) -> i32` | call native `index` with encoded args; 0 ok, 1 threw |
| `bunwasm_result_ptr/len()` | the encoded result (or error) of the last call |

Values cross as a small tagged encoding that mirrors `Val`:

| tag | type | payload |
|---|---|---|
| 0, 1 | undefined, null |
| 2, 3 | false, true |
| 4 | f64 | 8 bytes LE |
| 5 | string | u32 length + UTF-8 |
| 6 | bytes | u32 length + data |
| 7 | array | u32 count + values |
| 8 | object | u32 count + (key, value) pairs |
| 9, 10 | BigInt (i64, u64) | 8 bytes LE |

An error result is `{kind, message, name, props}`, which `nativeError()` turns back into a JS error. The codec lives in `engine_host.rs` (`encode`/`decode`, with unit tests) and in the `Writer`/`Reader` classes in `engine-host.js`.

### Host-only natives

`install_host_natives` adds five natives:

- **`hostUseModuleRecords()`:** makes this process parse every module, including its first preparation pass, in record mode. A host without a module store calls it once, before the entry.
- **`hostModuleRecord(path)`:** the module's registration record (`{format: "esm", record}`), or the format of a CommonJS, JSON, text or builtin key. See below.
- **`hostModuleSource(path)`:** the transpiled ESM source, plus the byte spans of every static and dynamic import specifier, each resolved to a module key or an error. Used with a module store.
- **`hostCjsSource(path)`:** the CommonJS-wrapped source. Its name is `__bunwasm_cjs__`.
- **`polyfillSource(name)`:** the embedded runtime JS (`bootstrap`, `builtins`, …).

### Startup

1. `wasi.start(instance)` runs Rust `main` up to `bunwasm_ready() === 1`.
2. `startEngineHost({instance, moduleUrls, fetch, onExit, onEnd})`:
   1. `describe()` builds the `native` object: data natives become JS functions over `bunwasm_call`, and the value natives are added.
   2. It evaluates `bootstrap.js` with indirect eval, which installs the polyfill globals (`process`, `Bun`, timers, web APIs, `require`).
   3. It installs the module hooks, the native-fetch adapter and the rejection watchers, runs the entry, and starts the loop.

Before bootstrap replaces them, `engine-host.js` captures the host's own `setTimeout`, `MessageChannel`, `queueMicrotask`, `Blob`, `URL.createObjectURL`, `TextEncoder`/`TextDecoder` and `AbortController`.

## Event loop: the host owns it

The host engine owns the microtask queue and the worker's task loop, so the runtime cannot run a loop of its own. `engine-host.js` drives the polyfill timers:

- **`pump()`** is one macrotask. It runs due timers and immediates through `internal.runTimers()` and schedules the next turn: a `MessageChannel` post when something is due now, a native `setTimeout` for the next deadline. That includes a timer without a reference, which doesn't keep the loop alive but comes due while something else does. Microtasks run natively between turns. A page reports a turn's unhandled rejections in a task of its own right after that turn, so the message is sent a second time before the next turn begins.
- **Waking the loop:** the polyfill's timer insertion and `setImmediate` call `native.wake(ms)`, so a timer created while the loop is waiting re-arms it. This covers timers from a `then` callback or under top-level await (fixture `tla-timers`).
- **`track(promise)`** counts host async work: native fetch and dynamic imports. The program isn't idle while that count is non-zero.
- **Idle:** with no timers and nothing tracked, the loop waits one more macrotask, because Chromium reports unhandled rejections in a later task. It then emits `beforeExit` (which may schedule more work), runs `exit` handlers, flushes, and calls `onEnd(code)`. That ends the process in the kernel and lets go, so the page can end the Worker at once and Chromium gives its memory back. Promise jobs that an `exit` listener has queued still run until then. They can't print, write or send any more, but they can change shared memory, which Bun on Linux doesn't let them do.
- **`process.exit()`** never returns. It runs the `exit` handlers, flushes and calls `onExit`, which ends the process in the kernel and then waits until the kernel has ended the Worker. So no `finally`, callback or microtask of the program runs afterwards. The end after an uncaught error is the same. In Chromium such a Worker keeps its memory for two more seconds, so a page that starts more than about 120 of them in that time gets status 126.
- **`process.nextTick`:** the tick queue is drained by a native microtask. Bun runs ticks before promise jobs that were queued earlier, but the host's job queue can't be reordered. Instead, `Promise.prototype.then` is wrapped, and each callback drains pending ticks before it runs. `queueMicrotask` goes through `then`, so the fixtures' orderings match Bun. The same wrapper restores the AsyncLocalStorage context the callback was registered in.
- **Uncaught errors and rejections** go to the polyfill's `handleUncaught`/`handleRejection`, so `process.on("uncaughtException")` and Bun's error printing behave as in the Worker. They come in from the worker's `error`/`unhandledrejection` events.

## ES modules: records, with live bindings

Every ES module loads as a registration record, which the runtime's loader (`crates/bunwasm-runtime/src/js/esm_loader.ts`, driven by `web/src/module-records.ts`) links and evaluates. No service worker is needed:

1. `hostUseModuleRecords()` switches the guest's transpiler to record parsing before the entry runs. `hostModuleRecord(key)` then returns the module's record (`crates/bunwasm-transpiler/src/register.rs`): its requests, its exports with the local binding behind each, and a generator body whose imports read live bindings from the loader. Every identifier the record adds is allocated so it never names or captures one of the module's own. Invalid module source, including a module early error such as `new.target` outside every function, comes back as a `SyntaxError` before any module of the graph runs. CommonJS, JSON, text and builtin keys come back as their format and run through `require`, as below.
2. Each record is printed as `export default (…)` and imported from a `blob:` URL. The URL ends in `#<path>`, and the URL → path table maps stack frames back to the file in V8 and WebKit. Fetching never sees the fragment, so no module request reaches the server or a service worker.
3. The loader links the whole graph before evaluation, so cycles, hoisted functions, TDZ errors, top-level await, `import.meta`, exact namespace objects and dynamic `import()` behave as in Bun. It captures the built-ins it uses when the process starts, so user code that changes `Promise`, `Map` or `Array` prototypes does not change module loading. Linking reuses the resolutions the graph's own preparation made: importers in one directory share them, they are dropped as soon as this process changes a path, mock or plugin module, and nothing keeps them after the link.
4. The record's printed source maps back through the source map, including calls through imported bindings and the global `arguments`.

Records differ from Bun in one place: `Function.prototype.toString` of module code returns the printed record's text, with the file's names and structure but not its formatting, comments or literal spelling.

CommonJS, JSON, text and builtin (`node:*`, `bun:*`) imports are evaluated through the polyfill `require` machinery, so they share `require.cache`. A module that imports one gets `default` and one named export per enumerable key at import time, which is Bun's CJS interop. CommonJS itself is compiled by indirect `eval` of the wrapped source, with `//# sourceURL=<path>`. Its `import(…)` calls are routed through the same dynamic-import hook as in ES modules.

**`require()` of an ES module** can't evaluate the host ES module synchronously. Instead, Bun's bundler converts the file (`Transpiler::esm_to_cjs`: format `cjs`, every import external, inline source map), and the result runs as CommonJS. Its imports become `require()` calls read through live getters, and stack positions map back to the file through the conversion's own source map (`PositionMap::converted`), not the one recorded when the format check prepared the file. As in Bun, top-level await in such a module is an error. A file that is both required and imported runs twice: once as the converted CommonJS copy, once as the ES module. Both copies run under the file's name, so once the file is imported its frames map through the ES module's positions, and frames from the converted copy may then show compiled lines.

The entry is an import of the main module. `bun -e` code goes through the same path, as a virtual `[eval]` module. `bun test` loads each test file as a module under the polyfill test runner.

## Stack traces and source maps

The engine's stack is mapped back to the original TS/JS positions with the same source maps (`native.mapPosition`), and printed with Bun's format by the shared inspect code.

**V8 (Chromium)** calls `Error.prepareStackTrace` with structured call sites, and `formatCallSite` in `bootstrap.js` formats them:

- File names come from `getScriptNameOrSourceURL()`, which is the `sourceURL` for eval'd CommonJS. `internal.displayName` maps them through the URL → path table.
- Frames from the host glue and the worker bundle show as `bun-wasm:host` and are dropped like other runtime frames.
- The call sites that a program's own `Error.prepareStackTrace` gets answer with the same file and position (`host_call_sites.ts`), as Bun's do.
- V8 counts the runtime's frames against `Error.stackTraceLimit`. Errors from native calls and from `Buffer` are captured with room for them (`withStackRoom`), and the text is cut to the program's limit.
- Strict-mode frames hide their function. A nameless frame is top-level (printed bare) only when its enclosing position is 1:1; otherwise it prints `<anonymous>`, as in Bun.
- V8 puts `new Error()` at `new`, while Bun (JSC) puts it at the constructor name. The column is moved past `new `.

**Firefox** ignores `prepareStackTrace` and gives text, `name@url:line:col`. `stack_trace.ts` replaces the `stack` accessor of `Error.prototype`: the text is parsed (`parseStack` in `inspect.js`) with the same `displayName` and `mapPosition` steps, and `error.stack` is Bun's text or what the program's own `Error.prepareStackTrace` makes of it.

**Safari** gives the same kind of text, but writes it into each error by itself. `error.stack` stays in Safari's format, and only printed errors have Bun's. Evaluated code, such as a CommonJS module, has no file or line there.

## The kernel

The adapter hands `startEngineHost` one thing of the kernel: `o.news`, a word that moves when a child ends, a signal comes, or a descriptor changes that the program has looked at. An idle event loop waits on it (`web/src/news-listener.ts`).

Everything else is a call of the guest to its C library, as in any other program: files, processes, sockets, signals. `fetch`, `Bun.serve`, `node:http` and `node:net` work as described in [Network](network.md). They don't use the browser's own `fetch` or `WebSocket` in the program's Worker.

## Promise state and AsyncLocalStorage

The host engine exposes neither, so the browser engine reconstructs both:

- **Promise state:**
  - The host records a promise's state where it sees the promise settle: `Promise.resolve`, `Promise.reject` and `Promise.withResolvers` (synchronously at creation), and every `then` callback, which now always runs and defaults to what the missing handler would do.
  - The constructor is not replaced, so `instanceof`, `constructor` identity, species and `await`'s fast path are unchanged.
  - Promises settled elsewhere (`new Promise`, async functions, runtime APIs) print as `<pending>`.
- **AsyncLocalStorage across `await`:**
  - For this build, Bun's printer (patch `0008`) prints `await x` as `__bunwasm_resume(__bunwasm_capture(), await x)`. Arguments evaluate in order, so the context is captured before the suspension and restored when the function resumes.
  - A rejected `await` throws before `resume` runs, so an async body whose own statements hold a `try` or a `for await` (an *S body*, including a module top level that awaits) gets a different shape. It declares `let __bunwasm_s = 0;` after its directives. Its awaits become `__bunwasm_resumed(await __bunwasm_id(x, __bunwasm_s = __bunwasm_capture()), __bunwasm_s, __bunwasm_s = 0)`, which awaits `x` itself (no extra `then` or `constructor` reads, no extra jobs) and leaves the captured frame in `__bunwasm_s` when `x` rejects. Every `catch` and `finally` block starts with `__bunwasm_caught(__bunwasm_s, __bunwasm_s = 0)`, which re-enters that frame. A synchronous throw finds `__bunwasm_s === 0` and keeps the current frame.
  - Async generator `yield x` in an S body is printed as `__bunwasm_id(yield __bunwasm_id(x, __bunwasm_s = __bunwasm_capture()), __bunwasm_s = 0)`. `%AsyncGeneratorPrototype%.throw` is wrapped so the handlers it runs synchronously keep the caller's frame; the wrapper keeps `name` and `length`, but its `toString()` is no longer native code.
  - `for await` prints as `{ let __bunwasm_c; try { for await (… of __bunwasm_c = __bunwasm_iterate(y)) { try { __bunwasm_entered(__bunwasm_c); … } finally { __bunwasm_caught(__bunwasm_s, __bunwasm_s = 0); } } } finally { __bunwasm_exited(__bunwasm_c); } }`. `__bunwasm_iterate` gets the iterator itself with the reads and calls of `GetIterator` (a sync iterable stays sync, so the engine still adapts it) and notes the frame only once `next()` or `return()` has returned, right before the implicit await. An async iterator method that throws synchronously therefore leaves nothing pending. For a sync iterable the engine's adapter turns such a throw into a rejection the loop awaits, and awaits on close even when the iterator has no `return`, so the record notes the frame in those cases too. The body starts in its `next()` frame; a rejected await in the body re-enters its own frame before the iterator closes; the outer `finally` runs after the iterator closed on every exit, labeled `break` and `continue` to an enclosing loop or block included, and re-enters the frame of the last `next()` or `return()`. Labels stay on the loop.
  - `__bunwasm_s`, `__bunwasm_c` and the other `__bunwasm_*` names are reserved in printed code. The shapes have a version (`describe().prepareVersion`), which keys the runtime's cached printed sources.
  - Known gaps, measured against Node by `tests/async-context-rejection`: a rejection out of `yield*` caught in the delegating generator sees the frame at delegation start (G1); an async generator's `finally` after `return()` from another frame sees its last `yield`'s frame (G2); destructuring or defaults in `catch (pattern)` run before the hook (G5); `await using` is not hooked (G6); a rejected `return x` in an async generator reaches its handlers without a hook.
  - Plain `.js` files that contain `await` go through the transpiler in this build so that they get the hooks, and their stacks stay source-mapped.
  - `then` callbacks, timers, ticks and immediates carry their own context.
  - The TC39 AsyncContext proposal (`AsyncContext.Variable`) would make the hooks unnecessary. It was at stage 2 at the time of writing and no engine we target ships it, even behind a flag.
  - **Leak, and how it is contained:** a resumed context would stay set for whatever runs after the function suspends again or returns. A microtask puts the previous context back once the resumed job left it unchanged. Native jobs queued before that microtask (for example a MessagePort event in user code) can still see the resumed context.

## Next.js request context

Next.js in development can lose request data in the browser engine. If a layout suspends while Next resolves metadata, the page can resume without its `AsyncLocalStorage` store and throw E696. There is no workaround.

The [metadata case](bun-patches/next-metadata-context.md) uses four captured functions from Next.js 15.5.6. The layout alone finishes. Adding a page causes a second store lookup after a raw `await`. This isolates the continuation failure without making an HTTP request.

## Tests

Run the [browser fixtures](development.md#run-the-tests) against the prepared programs. The page tests also exercise the binary codec, module records, stream state and buffer transfers.

## What is inherently different

These follow from running on a standard JS engine without engine hooks. The differences are:

| what | browser engine |
|---|---|
| Promise state | Known only for promises settled where the host sees it (see above). Others print as `<pending>`, and `Bun.peek` returns them unchanged. |
| AsyncLocalStorage | Carried across `await`, rejected awaits, async generators and `for await` by the transpiler hooks, with the gaps listed above. Runtime-built constructor/eval/vm/module code is prepared as described below; unwrapped native job entry remains separate. |
| `require()` of an ES module | A converted CommonJS copy, separate from the ES module instance if the file is also imported. |
| `Function.prototype.toString` of module code | The printed record's text: names and structure as written, formatting, comments and literal spelling may differ. |
| Proxy detection, Map/Set iterator entries in `console.log` | Inspection prints less, e.g. a Proxy prints as its target. |
| `process.memoryUsage()` | `performance.memory` where available (Chromium), else zeros. `rss` equals `heapUsed`. JavaScript buffers are the page's memory, not the program's linear memory. |
| `process.versions` | Names no engine: a page's Worker reports no engine version. |
| State of a web stream | Streams are the page's own and don't tell their state. `console.log` prints `ReadableStream {}`, `node:stream`'s `isReadable()` answers `null` and `isDisturbed()` `false`. The error of a fatal `TextDecoderStream` has the page's words and no `code`. |
| Depth of recursion | A page's Worker has a stack of about 500 KB in Chromium. `JSON.stringify` with a replacer, a getter that calls itself or a chain of `else if` reaches its `RangeError` earlier than in Bun, somewhere below 4,000 levels. |
| Unhandled rejections | The page reports them one at a time, and the microtasks that a listener queued run before the next report. Bun reports all of a turn first. Both do so before the next timer or immediate. |
| `process.env.TZ` | Changes the variable only: the page's `Date` and `Intl` keep the host's zone. |
| Stack strings | `error.stack` is Bun's text in Chromium and Firefox. In Safari it is `f@url:line:col` with module addresses, and without a file or line for CommonJS modules and other evaluated code. |
| `process.nextTick` vs `await` continuations | Ticks run before `.then`/`queueMicrotask` callbacks queued earlier, but not before `await` continuations queued earlier. |


### Runtime-built source and async context

Runtime-built JavaScript uses insertion-only preparation through Bun's parser.
This includes all four dynamic constructors, their prototype `.constructor`
routes, direct and `(0, eval)` calls, including spread arguments, `vm.Script`, vm contexts, `vm.compileFunction`,
and the complete CommonJS `_compile` wrapper. A native continuation provider
bypasses the hooks. Constructor argument conversion happens once, in order;
preparation never wraps an awaited value in an extra promise or thenable.

The text cache key contains the guest preparation version, process/thread realm,
parse goal with constructor argument lengths, map policy, and source payload.
Only edit and column vectors are cached, never functions or request stores.
The cache is bounded to 16 MiB and skips entries over 4 MiB. Named column tables
replace prior entries after HMR and are bounded separately. Constructors use
unique self-contained sourceURL fragments instead of mutable caller-name tables.
Their metadata stays with live generated code, including nested closures and error
frames, without retaining functions in the cache. The original explicit name and
caller provenance are retained; relative source-map URLs keep their original base.
`sourceURL` and
`sourceMappingURL` comments survive unchanged. Lines stay exact. The runtime's
stack formatter corrects inserted columns before existing source-map offsets.
A debugger may see the generated source identity and raw shifted
columns on lines containing hooks. WebKit currently omits coordinates entirely
for the tested async direct-eval frame, even without preparation. Its prepared
frame matches that native control; the column table itself remains available.

`BUN_WASM_PREPARE_TRACE=1` prints preparation version, realm, goal, map policy,
origin, name, byte count, edit count, duration, cache hits, and parse fallback.
`bun:internal-for-testing` exposes preparation counters and the text preparation
entry point used by regression tests. Parse failures evaluate the original text,
so the engine remains responsible for its own syntax errors.

The following bounded gaps remain. These are not full-language continuation
semantics.

- G1: an async generator's `yield*` rejection handler sees the delegation-start frame.
- G2: async generator `finally` after `return()` can see the last yield's frame.
- G3: a global accessor named `eval` is read twice; `with (proxy)` sees extra callee lookups.
- G4: `with (proxy)` sees hook-name lookups.
- G5: catch-binding destructuring and defaults run before the handler hook.
- G6: `await using` implicit suspension is unhooked and counted.
- G7: aliased, member and optional eval calls are unprepared.
- G8: the async-generator `.throw` wrapper changes its function identity.

Host-originated job entry, raw polyfill awaits and a passing Next/HMR
context gate remain separate work. User-created data/blob modules and
`importScripts` outside the loader are not prepared.

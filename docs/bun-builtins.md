# Bun JavaScript builtins

The browser runs Bun's generated module factories. Public modules switch to these factories only after a measured comparison. The generated registry also contains modules that still need native bindings; listing a module does not enable it.

## Module loader

`scripts/generate-bun-builtins.sh` runs Bun's own `src/codegen/bundle-modules.ts` in a private temporary directory. It selects production codegen with `TARGET_PLATFORM=linux` and `TARGET_ARCH=x64`. Linux selects the POSIX API branches supported by this WASI guest. Bun rejects wasm32 codegen in node:os with bundleError for endianness and machine. The generator rejects any selected source that refers to process.arch, so no architecture-specialized module ships under the host architecture policy. Porting those modules needs a real WASI codegen policy. This does not give WASI a Linux kernel or native processes.

The generator consumes `tmp_modules/modules_out`, immediately before Bun rewrites ordinary `__intrinsic__` identifiers to JSC's `@` syntax. TypeScript's JavaScript AST rewrites those identifiers into a factory-local `intrinsics` object. String literals and regular expressions keep their contents. The export marker becomes a return statement. Intrinsic property calls use captured Function and Reflect operations. Private property names become stable, per-runtime symbols.

`scripts/bun-builtins.json` selects module roots. Their generated static dependency closure is embedded in `crates/bunwasm-runtime/generated/builtins/`. All other source stays out of the wasm. The full catalog lists every registry entry and every generated native-hook ID. Its revision is the last commit affecting src/js, codegen, the native-module list, or the error-code table. Each JavaScript entry also records its original source hash. It is review metadata and is not embedded in the wasm.

The Rust `bunBuiltinSource` data native returns one factory source. Its registry, source lookup, hook names, and the table of errors live in the native function table. The adapter compiles it with the existing `native.evalScript`, which uses the Worker's evaluator. It does not evaluate the factory body. `src/js/bun_builtins.ts` invokes that body on first require and caches its exported value by Bun's registry ID. Failed initializations can be retried. Circular initialization fails explicitly instead of recurring indefinitely. CJS require and ESM import share the existing builtin registry and its exports.

An unembedded public dependency delegates to the existing `internal.builtin` implementation. An internal dependency listed under `runtimeProvided` in `scripts/bun-builtins.json` resolves to the runtime's own implementation, mapped in `bun_builtins.ts`; `internal:streams/duplex` is the `node:stream` Duplex, and `internal:tls` and `internal:webstreams_adapters` come from `bun_provided_internals.ts`. Any other unembedded internal dependency fails explicitly. This is the module migration boundary, not support for mixed software versions. No new global variables or prototype properties implement intrinsics. Before application code runs, bootstrap stores the original intrinsic constructors and adapter primitives in a frozen runtime-owned table from `bun_builtin_globals.ts`. This realizes the runtime Buffer constructor during bootstrap. The lazy adapter receives those captured values instead of reading mutable globals. Its code and generated factories still load and compile only when a switched module first requires them.

## Intrinsics

The generated [catalog](../crates/bunwasm-runtime/generated/builtins/catalog.json) lists each module's intrinsic names, private property names, dependency IDs, and native-hook IDs. Names below omit Bun's `$` prefix.

| Intrinsic | Implementation | Limit |
| --- | --- | --- |
| Array, ArrayBuffer, Buffer, Promise, String, RegExp, Uint8Array, stream constructors, Infinity, isFinite, undefined | Original runtime globals captured before application code | A global the runtime does not implement remains unavailable. Replacing a public global before or after import does not change its intrinsic. |
| call, apply, bind | Captured Function methods and Reflect.apply | User-defined own call/apply/bind properties do not intercept them. |
| getPrototypeOf, setPrototypeOf, getOwnPropertyDescriptor | ECMAScript object operations | No engine-specific layout assumptions. |
| isCallable, isObject, isJSArray, isArray | JavaScript type checks and Array.isArray | No native hook. |
| isPromise, isProxy, isError | Worker value bindings | Same implementation as runtime introspection. |
| newArrayWithSize | New array with the specified length | Creates holes, as Bun's builtin expects. |
| getByIdDirect | Own property descriptor value | Does not invoke accessors or inherited getters. |
| putByIdDirect | Define an own writable enumerable configurable data property | Does not invoke inherited setters. |
| getByIdDirectPrivate, putByIdDirectPrivate, private property accesses | Per-runtime Symbol keys | Symbols are discoverable by Reflect.ownKeys. Modules requiring engine-private secrecy remain blocked. |
| internalModuleRegistry, getInternalField, createInternalModuleById | Per-runtime module cache and lazy loader | Initialization cycles report an unsupported operation. |
| makeTypeError, throwTypeError, throwRangeError | ECMAScript error constructors | No native hook. |
| makeErrorWithCode | Generated table of codes with class, name and text; `bun_native_errors.ts` for the messages that ErrorCode.cpp composes | A code whose text is an argument takes it from the caller. |
| makeAbortError, toClass, arrayPush, putByValDirect, isMap, isSet, isRegExpObject, isTypedArrayView, getInternalField, putInternalField, asyncContext | JavaScript, and the runtime's own type checks and async context | asyncContext has the one field that Bun's modules read. |
| lazy | `bun_native_hooks.ts`, by the name of the native symbol | A function that is not there returns a callable that throws on invocation. A binding object that is not there throws at once. |
| requireMap | Explicit ERR_BUN_BUILTIN_UNSUPPORTED | Needs Bun's CommonJS cache protocol; it is distinct from the builtin registry. |
| Any other intrinsic | Explicit ERR_BUN_BUILTIN_UNSUPPORTED | No fake successful result. |

## Native hooks

No native hook is needed by `internal:freelist`, the initial loader probe. Engine operations already available through the runtime are reused rather than implemented separately for each engine.

| Hook | Implementation | State |
| --- | --- | --- |
| bunBuiltinSource | Shared data-native source lookup | Implemented. |
| evalScript | Existing Engine and host script evaluator | Implemented. |
| bunBuiltinNames | Generated upstream registry names | Implemented. |
| bunBuiltinHookName | Generated JS2Native dispatch names | Implemented. |
| bunBuiltinError | Bun's table of errors, including alternate constructors | Implemented. |
| $then, $resolve, $reject | The engine's own functions, taken before the program runs | Implemented. |
| createBunTTYFunctions, jsFunctionBunStringWidth | The runtime's terminal natives and `Bun.stringWidth` | Implemented. |
| isPromise, isProxy, isError | Existing Engine methods through engine_natives.rs | Implemented. |
| Other Bun JS2Native IDs | `bun_native_hooks.ts` has the validators and what the switched modules call ([record](bun-patches/bun-native-hooks.md)) | The rest throw ERR_BUN_BUILTIN_UNSUPPORTED with the ID and upstream symbol. |

The catalog is the complete hook inventory. The following groups block the next module switches.

| Modules | Blocking hooks or behavior |
| --- | --- |
| events | EventTarget integration, async resource hooks. |
| util, assert | Native comparison and assertion bindings. Local inspection already adapts Bun's inspector. |
| path | createNodePathBinding in Path.cpp. Bun's JavaScript wrapper still needs that binding. The runtime now uses Bun's `bun_node_path` Rust algorithms with adapters for guest cwd and JavaScript arguments. |
| url | Native URL and ICU bindings, parser and formatting hooks. |
| string_decoder | Native module NodeStringDecoder, not a src/js JavaScript module at this revision. |
| buffer | Native module NodeBuffer, with additional engine-specific allocation and encoding hooks. |
| stream | Native stream transfer and sink bindings, buffer dependency. |
| http | The native `HTTPParser` and the socket fields of Bun's server. |
| http2 | The native `H2FrameParser`. |
| cluster | A listening socket that several processes share. |
| fs, net, child_process | Native filesystem and socket bindings, streams, and process facilities. WASI host restrictions still apply. |

## Per-module status

| Module | Status | Reason |
| --- | --- | --- |
| internal:freelist | Bun's | Loader probe; no native hooks. Not a public Node module. |
| querystring | Bun's | Four focused upstream files pass in the browser, versus one before. |
| punycode | Bun's | The focused upstream file passes in the browser, versus zero before. |
| node-fetch, undici, isomorphic-fetch, @vercel/fetch | Bun's | Resolved ahead of `node_modules`, as in Bun. See [the record](bun-patches/bun-thirdparty-fetch-builtins.md). |
| dns, dns/promises | Bun's | `Bun.dns` and the native resolver are ours. See [the record](bun-patches/dns-lookup-capability.md). |
| test | Bun's | On the runner of `bun:test`. |
| perf_hooks | Bun's | `performance` and the histogram are ours. See [the record](bun-patches/node-perf-hooks.md). |
| v8 | Bun's | Its serializer is ours, through `bun:jsc`. |
| diagnostics_channel, domain, timers, inspector/promises, wasi, stream/iter | Bun's | |
| cluster | Bun's Worker class | The primary is ours, without workers. |
| events | Blocked | EventTarget and async resources. |
| util, assert | Ours | Native comparison and assertion binding. The parts that few programs use follow Bun's file ([record](bun-patches/node-util-exports.md)). |
| path | Blocked | Path.cpp binding. |
| url | Blocked | URL and ICU native bindings. |
| string_decoder | Blocked | Native module, no engine-independent Bun JavaScript implementation. |
| buffer | Blocked | Native module and allocation bindings. |
| stream | Blocked | Native streams and dependencies. |
| readline, readline/promises, tty | Bun's | Over the runtime's own streams and terminal functions. See [the record](bun-patches/readline-input.md). |
| http, http2 | Blocked | Their native parsers. |
| sqlite | Ours | Bun's module is C++. See [the record](bun-patches/node-sqlite.md). |
| console | Bun's constructor | The global singleton remains ours. ConsoleObject.ts is a global-object builtin, outside the module registry. |
| Remaining public modules | Ours | Not switched by the loader mechanism. |

## Names

One name that is missing ends a whole program, since an import of it is a syntax error. `tests/fixtures/builtin-names`
compares the exports of every built-in module, and the members of what they name, with two lists made from Bun 1.4.5 on
Linux:

```sh
bun scripts/generate-builtin-names.ts
```

`exceptions.json` beside them holds what is missing here with its reason. An entry that is no longer needed fails the
fixture as a missing name does, so the list only shrinks. What a browser can't do is exported too, and says so when it is
called.

## Verification

`scripts/generate-bun-builtins.sh --check` repeats Bun's codegen and checks the committed generated outputs. `tests/fixtures/` has programs that use the modules.

## Intrinsic capture

The intrinsic table holds original constructor values captured during bootstrap, before application code runs. Replacing a public String or Buffer before the first import or after it does not replace the corresponding intrinsic. Adapter primitives such as Object, Function, Map, Set, Reflect, Proxy, Symbol, and error constructors are captured too. The browser engine separately captures its original String for evaluator, import, and fetch coercions.

Capturing the original Buffer realizes the existing runtime Buffer module during bootstrap. The generated Bun factories still compile only on first require. Loader regressions check zero factory compilations at adapter initialization, one on first require, and no additional compilation on a cache hit.


## Console constructor

`node scripts/generate-bun-console.mjs --check` checks the generated
`createConsoleConstructor` from Bun's `src/js/builtins/ConsoleObject.ts`.
Bun's node:console factory only returns the global console. Its constructor is
not in the module registry, so the runtime's lazy polyfill loader embeds that
function separately. The [provenance ledger](bun-patches/bun-console-constructor.md#bun-console-constructor)
records the lowering and original adapter. All engines share this code.

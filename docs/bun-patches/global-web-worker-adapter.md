<a id="web-worker-adapter"></a>

## Global Web Worker adapter

Class **Host feature**, original adapters. `crates/bunwasm-runtime/src/js/web_worker.ts`
implements the global `Worker` constructor and the worker-global message API.
Its Web boundary converts transfer sequences before validating transferable objects,
duplicates, detached buffers, marked objects and WebAssembly memory. Callable
iterables and callable options bags participate in WebIDL object conversion. Rejections
match host Bun 1.4.2 error classes and messages before serialization or detachment.
The host engine exposes the existing memory-buffer classifier from the original
TypeScript adapter in `web/src/buffer-transfer.ts` for this boundary check. It knows the buffers that
`buffer`, `toFixedLengthBuffer()` and `toResizableBuffer()` of a memory return.
It wraps the separate-guest execution, clone, port, reference and termination
contracts in `worker_threads.ts`. Port packets retain transferred ports for
web events while Node listeners and synchronous receives still return the data. `web.js` installs the constructor and blob URL
entry points. `web/src/worker-main.ts` (loaded by the `web/src/worker.ts` entry) captures the physical browser worker sender
before the guest installs its own `postMessage`. After the Waffle layout split,
the Bun worker passes captured host messaging and event methods into the generic
bootstrap, so guest globals cannot replace the physical worker transport. The first worker message carries the inline source, the File name if present
and the Blob MIME type. The original `installWorkerSource` adapter registers that
source in the child. The loader follows Bun's `src/runtime/webcore/Blob.rs` at
`a7733435cf40429e3b35c36072769df2052b80f1`. A File uses its extension.
For a Blob, Bun's `src/http_types/MimeType.rs` and `src/bundler/options.rs`
select the loader. The Blob already has a normalized type, so the loader calls
`MimeType::init` directly. Plain text and unspecified types default to TSX.

Bun's text and JSON loaders produce a default export without a symbol for its
name. The registration pass prepares the data as JavaScript before adding the
worker startup hook, just as it prepares a file module. A CSS File loads as text in
a worker. A Blob with the MIME type `text/css` uses Bun's TSX fallback.
`tests/fixtures/worker-inline-loaders` checks both forms.

The shared worker initializer installs worker globals and sets `Bun.isMainThread` to false. Web entries import preloads before the requested module.

The original adapter in `crates/bunwasm-runtime/src/modules.rs` marks entry-body
startup through an import-meta hook.
The TypeScript worker initializer opens its incoming port at the next microtask,
after synchronous entry code installs handlers. Both file and inline entries go through
`runMain`, so the worker can await its preloads before importing the entry.
Only an await in the entry itself affects its module type. This prevents delivery during asynchronous module
loading and still permits message handling during top-level await.

The reference contracts are Bun's `src/js/node/worker_threads.ts` and
`src/jsc/bindings/webcore/Worker.cpp` at the pinned revision in this ledger's opening
paragraph. Their implementation depends on JavaScriptCore native bindings and
cannot run through our portable builtin loader. This adapter copies no upstream
implementation. It adds no host ABI slots and leaves browser module serving
unchanged.

`tests/fixtures/web-worker` exercises URL entry points, options, transfer lists,
worker-global events, preload, errors, natural close, termination and nested
workers. `web/tests/browser-web-workers.ts` runs the same fixture in Chromium and
WebKit in the browser. Object URLs are local to their creating guest and their
contents are captured when constructing a worker.

The registry now belongs to the original
[object URL adapter](url-errors-object-urls.md), shared with the standard
`node:buffer` resolver. Worker entry resolution uses that registry; the worker
module no longer owns duplicate object URL creation or revocation methods.


## Classification

| Patch or source | Class | Change |
| --- | --- | --- |
| [Global Web Worker adapter](#web-worker-adapter) | Host feature | Original TypeScript EventTarget and worker-global adapters over the existing thread transport. |

[Ledger scope and pinned revisions](scope.md).

## Portable filesystem watcher

Class **Host feature**, original adapter: `js/fs_watch.ts` over `inotify` (`watch_natives.rs`). Bun's
`src/js/internal/fs/watch.ts` at `cd95fa7a13b3f13be73e512b38ec111c1c228084` wraps a native watcher that
these engines can't call, and nothing of it is copied.

- **One descriptor for a program.** The event loop waits for it like for any other. There is no timer and
  no scan of a tree. Watchers of the same file share one watch of the kernel and keep their own
  encoding, listeners, `ref` and abort signal. A recursive watch is one watch (`IN_RECURSIVE`).
- **Order:** `io_pump.ts` steps watches before sockets, so a change that can be read now reaches its
  listeners before a request handler of the same turn runs.
- **Errors** are events with `syscall: "watch"`, and the `close` event follows. When the kernel dropped
  events the code is `EOVERFLOW`. A `change` listener that throws ends its watcher in the same way.
- **Listeners:** both overloads register the caller's function itself, as Node v22.14.0's `lib/fs.js`
  `watch()` does. An unknown encoding is `ERR_INVALID_ARG_VALUE` before a file is looked at.

[`fs.promises.watch`](fs-promises-watch.md) wraps this watcher. [`watchFile`](fs-watch-file.md) asks
`stat` again and again. The `fs-watch*` fixtures run in a page, and
`scripts/runtime-fs-watch-{options,events}.test.ts` cover options, order and the end of a watcher.

## Watcher callback frame

A watcher captures the async-context frame current at `fs.watch()` once the native watch opened
([resource frames](0008-await-context-hooks.md)). Its change and error events, and the close event an error
causes, run in that frame although the host pumps at root. A listener that closes the watcher and then
throws gets its `error` event in the same frame. A caller's `close()` and an abort keep their own frame.
Closing releases the frame in a `finally`, also when the constructor fails, so a closed watcher kept
reachable holds nothing once its queued close event ran. Native Bun and Node report the watch frame for
change events; error and close parity was not measured natively.

## Classification

| Patch or source | Class | Change |
| --- | --- | --- |
| [`js/fs_watch.ts`, `watch_natives.rs`, `js/io_pump.ts`](#portable-filesystem-watcher) | Host feature | Original watcher over `inotify` with Node's listener identity |

[Ledger scope and pinned revisions](scope.md).

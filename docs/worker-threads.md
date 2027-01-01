# Worker threads

`node:worker_threads` runs each worker as a child process of the program, with a Bun of its own.
The main guest exports `isMainThread = true`, `threadId = 0`, `parentPort = null`
and `workerData = null`. Workers have their own globals, positive thread IDs,
`isMainThread = false`, cloned `workerData`, and a connected `parentPort`.

## Supported operations

`new Worker` accepts an absolute or relative file path, a file URL, a data URL,
or a code string with `eval: true`. TypeScript files use the normal guest loader.
`argv`, copied `env`, `SHARE_ENV`, `workerData`, `transferList`, `stdin`, `stdout`,
`stderr`, and `resourceLimits` are supported. The supported explicit `execArgv`
flags are `--require`, `-r`, `--require=`, `--no-warnings`, `--expose-gc`, and
`--experimental-strip-types`. Other explicit flags throw
`ERR_WORKER_INVALID_EXEC_ARGV`.

Workers emit `online`, `message`, `messageerror`, `error`, and `exit`.
`terminate()` cancels the child guest and keeps it referenced until completion.
It resolves with the termination code, or `undefined` if it has already exited. `ref()`
and `unref()` control whether the child keeps its parent alive. A worker's
`process.exit()` ends that guest without ending its parent. Output goes to the
parent by default. With `stdout: true` or `stderr: true`, the corresponding Node
readable stream lets the caller consume it. `stdin: true` exposes a writable stream.
A worker that a signal ended emits `exit` with that status, and no `error` as for an uncaught
exception.

A worker ends with its program, and so do the workers that it started itself. It doesn't matter how the program ends, or
whether the worker is busy or stands in `Atomics.wait`. A signal that kills the program at once has the same effect as
`process.exit()`. Programs started with `Bun.spawn` or `child_process` go on, as elsewhere. WebKit has one exception: it
can't stop a script that computes in WebAssembly of its own, so the workers of a program that is killed in the middle of
that go on until the page is closed.

`MessageChannel`, `MessagePort`, and `BroadcastChannel` work within and between
guests. The global constructors match the module exports. Ports clone cycles,
arrays, Maps, Sets, dates, regular expressions, errors, boxed values, ArrayBuffers,
and typed-array views. ArrayBuffer transfers detach the sender. MessagePort
transfers move endpoint ownership and preserve queued messages and ordering.
Messages and transfer lists are validated before transfer ownership commits.

Ports queue cloned messages until `start()`, an `onmessage` handler, or a web or
Node `message` listener starts delivery. Synchronous receive removes a queued message
without emitting its event. Node event methods reuse the runtime's EventEmitter.
Closing a port cancels future delivery tasks and drops its pending queue.
When the handler of a message closes its port, the messages that are there already still come, and the ports in them
work, as in Node and Bun.
The close task disconnects the pair and emits `close` on both ends exactly once.
Messages already sent to the open peer stay queued even if it has not started.
Synchronous receives or later delivery drain that queue before the peer closes.
A pending peer close schedules no polling tasks. Explicitly closing the peer
discards its queue.
The peer can still post a synchronously received message before disentangling, as in Node. Bun 1.4.4 drops that one.
A post can take along the other end of its own channel, and then the channel is lost and a warning says so. The port
that posts can't go along.
`receiveMessageOnPort` accepts both MessagePort and BroadcastChannel. For a
BroadcastChannel it returns `undefined` without consuming queued messages, matching
native Bun 1.4.2. Node 26.7.0 instead returns the queued broadcast message. Reference
counts keep a listening port or open broadcast channel alive until it is closed or
unreferenced. Broadcast channels communicate across guests through the root broker.
A broadcast reads its value once, and all listeners get a copy of the same.

A message to another thread goes there as text, with ArrayBuffers and Blobs as base64. The text can have up to
160 × 2<sup>20</sup> characters. That is a buffer of almost 120 MiB, or a string of 160 MiB. A larger message throws a
`DataCloneError` at the post: nothing is sent, the transfer list stays with the sender, and the connection goes on. Native Bun
and Node have no such limit. Neither have messages between two ports of one thread, and shared memory doesn't count, so
a `SharedArrayBuffer` is the way for more.

The source of an inline worker (`eval: true`, a data URL or a Blob) goes through the same pipe
as `workerData` and the environment data. The worker reads them before it runs the script. Together they have the limit of one message, and `new Worker` throws the `DataCloneError` before it starts anything.
What a pipe doesn't take at once (64 KiB) goes out when the program gets back to its event loop, or while it stands in
`Atomics.wait`. A program that computes without a pause, or that waits in WebAssembly, holds up the start of a worker with more.

The `argv` and `env` options still go through process startup. A string of 128 KiB or more there throws `E2BIG`.

When a message can't be read, or comes to a port that is closed, the ports that it took along are closed too, and their
other ends get `close`. A post through a closed port sends nothing, but it does give away what is in its transfer list,
as in Node and Bun.

`setEnvironmentData` stores values by key identity within a guest. Workers inherit
a cloned snapshot at construction. A value of `undefined` deletes an entry.
`markAsUntransferable` permanently marks an object. Both structured clone and port
messages reject marked objects in transfer lists.

## Shared memory

A `SharedArrayBuffer`, a shared `WebAssembly.Memory` and a `WebAssembly.Module` can go to a worker and back, in
`workerData`, in messages and in the messages that wait in a transferred port. Everybody then has the same memory.
`Atomics.wait` works on every thread, the first one too, so a program can ask a worker and stand still until it
has answered. esbuild's `transformSync` does so.

A browser gives a thread a new shared object only in its event loop. A worker that stands in `Atomics.wait` until its
next task comes never gets there, and Angular's build sends such a worker two new signals with a task. So a worker has
a stock of buffers with 4 and with 8 bytes in advance, and `new SharedArrayBuffer(4)` answers one of them. It lasts for
64 of each length, and is filled again whenever the worker gets back to its event loop.

When the next message has any other new object, `receiveMessageOnPort` throws
`ERR_WORKER_MESSAGE_BACKING_NOT_ATTACHED` in such a worker. The message stays, and comes as soon as the thread gets
back to its event loop. Memory that a thread already has is not affected. Messages between two workers go through the
first thread of the program, so they wait while it stands still.

[How shared memory gets from worker to worker](bun-patches/user-shared-objects.md)

## Order between ports and broadcasts

Bun queues a thread's port messages and broadcasts on that thread's one task queue. What
another thread posted first arrives first, with two exceptions: a message may join a delivery
that is already due and so pass a broadcast posted before it, and one delivery stops after
1024 messages, so a broadcast can pass the rest of a longer backlog.

This runtime keeps the same order, between parent and worker in both directions and for a
`MessagePort` between two workers:

- A worker has one pipe in each direction, and its messages and broadcasts share it. What one
  thread posts to another therefore comes out of the pipe in the order of the posts.
- Messages and broadcasts between two workers go through the first thread of the program, which
  passes them on in the order in which it reads them.
- A broadcast waits for every message that the receiving thread has read by then, on all its
  ports. Each message is a task of its own, but those read before the broadcast run ahead of it,
  even when they came while an earlier batch was being delivered.
- Before the first thread posts a broadcast, it reads what its workers have sent so far. The
  rest of a long message, and one with new shared memory, may not be there yet.
- After 1024 messages in a row a port gives other immediates and due timers a turn, then goes
  on with the same batch. No message is dropped by that.
- A worker's `error` event comes after the messages the worker posted before it failed, within
  the same limit of 1024.

What remains weaker than one queue per thread:

- As in Bun, a message may join a delivery that is already due, a broadcast or `error` can pass
  what is left of a backlog after 1024 messages, and a worker that is still starting can see a
  broadcast before earlier messages.
- Unlike Bun, the posts of two threads to a third one are ordered by when the first thread reads
  them, not by when they were posted. A broadcast of one worker can pass an earlier message of another.
- A thread's broadcast to another channel of its own can pass a message that was sent to the
  thread before.
- A message with a new shared object holds back everything behind it in its pipe until the object
  is there. Broadcasts of other threads can pass it meanwhile.

## Host limits

How many workers can run is what the page has memory for, as for other programs. All of them share the
files.

Messages go through two pipes, which the worker gets beside its standard streams. When it ends, the
parent still reads what is left in them, and writing to it fails with EPIPE. In the worker,
`process.pid` and `process.ppid` are those that the program it belongs to had when the worker started. A program that the
worker starts has the worker's own process as its parent, and finds that number in `process.ppid`.

Workers report the requested `resourceLimits`. The browser sets the JavaScript stack size and controls the heap and code space. A page cannot enforce those limits per Worker.

`SHARE_ENV` propagates ordered updates before message and exit
events. It does not support synchronous polling loops across guests. VM contexts remain unsupported, so
`moveMessagePortToContext` validates its arguments and then throws.

Bun's upstream module needs its C++ `createNodeWorkerThreadsBinding` and native
web-worker constructor during initialization. These hooks are unavailable through
the builtin loader. This implementation uses original TypeScript adapters and starts
workers as processes. It copies no upstream implementation.

## Verify

```sh
bun tests/browser/run.ts --browser chromium worker-threads worker-execution worker-port-closure worker-broadcast-order worker-start-data worker-large-messages worker-ends-with-program worker-review
bun tests/browser/run.ts --browser chromium worker-shared-default shared-buffer-workers worker-shared-sync worker-shared-waiting worker-shared-ends worker-wasm
```

The fixture checks the main-thread exports, environment key identity, cyclic
cloning, synchronous draining, transfer markers, ArrayBuffer detachment, queued
Node events, web handlers, broadcast delivery, references, closing, and the
deadline of an unreferenced timer while a port keeps the guest alive. Its output
matches the adapter's contract. The separate `worker-threads-close` and
`worker-threads-close-queued` fixtures also pass unchanged on Node 26.7.0.
`worker-threads-receive` pins native Bun's BroadcastChannel behavior.
`worker-threads-peer-close` also passes on Node 26.7.0 and covers an unstarted
peer's retained queue, synchronous draining, later delivery, and explicit closure.

The worker-execution fixture checks isolated globals, cyclic data, buffer and port
transfers, queued messages, metadata, environment data, stdio, preload flags,
errors, explicit exit, termination of an infinite loop and a message flood,
nested workers, and references.

The `worker-review` fixture starts a fresh Bun process for each case so that
exit and exception handlers belong to one case. It checks unhandled errors
and throwing lifecycle listeners, two-million-byte messages during explicit exit
and exit listeners, atomic transfer rejection and constructor cleanup, termination
after unref without another reference, drained stdout and stderr above 64 MiB,
and termination after natural exit. Protocol parsing queues lifecycle delivery
as event-loop callbacks. Exit drains the outgoing control pipe before host
teardown. Worker streams have no cumulative subprocess capture limit.


## Global Web Worker

The global `Worker` constructor wraps the same guest execution as
`node:worker_threads.Worker`. It accepts file paths, file URL strings and objects,
data URLs, and object URLs made from Blob or File. TypeScript entry points use
Bun's transpiler. `name`, `argv`, `env`, `preload`, and `ref: false` configure the
worker. `preload` accepts a path or an array of paths. `data` is cloned at
construction and is available through `node:worker_threads.workerData`.
Entries are modules, including when `type: "module"` is specified. `smol` is
accepted as a memory-use hint. It does not change the guest engine's heap policy.

The parent receives EventTarget `open`, `message`, `messageerror`, `error`, and
`close` events. Property handlers work alongside event listeners. `MessageEvent.ports` contains
transferred ports in transfer-list order, including ports absent from the data. `open` precedes
entry execution, so a missing entry still produces `open` before `error`.
Messages sent before natural exit drain before `close`. `terminate()` requests
termination and suppresses later messages. The final `close` event follows host
completion. `ref()` and `unref()` control the parent's lifetime.

Incoming messages stay queued while dependencies and preloads load. Delivery
starts after the entry's synchronous code runs, including before a top-level
`await` settles. After that point, messages with no handler are dropped.
Messages posted to a running worker before a broadcast arrive before it, so installing a
handler from the broadcast callback does not revive earlier messages. While the worker is still
starting, a broadcast can overtake them, as in Bun. See
[order between ports and broadcasts](#order-between-ports-and-broadcasts).

Inside a web worker, `self` is the global object. `postMessage`, `onmessage`,
`onmessageerror`, `addEventListener`, `removeEventListener`, `dispatchEvent`,
`close`, and `name` are available. A message handler keeps the child alive.
`Bun.isMainThread` is false in both web and Node workers.

The adapter uses original TypeScript because Bun's implementation requires
JavaScriptCore C++ bindings. [Shared memory](#shared-memory) works here too. Object URL registries are local to a guest. Creating
a worker captures the blob's contents, so immediate revocation does not cancel
that startup. This differs from Bun's deferred blob lookup. Object URLs of another worker need lifetime support
of their own.

The focused fixture is `web-worker`.

## Known gaps

Cloning of the environment proxy, unsupported execution flags and `vm` APIs, diagnostics of loader errors, closing and inspection of `BroadcastChannel`, and the lifetime of shared object URLs. In October 2026, 64 of the 120 files in Node's parallel suite that make a `Worker` passed.

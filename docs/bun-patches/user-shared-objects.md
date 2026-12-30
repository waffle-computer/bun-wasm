# Shared memory between workers

Class **Host feature**, original adapter. `web/src/shared-objects/` takes a `SharedArrayBuffer`, a shared
`WebAssembly.Memory` and a `WebAssembly.Module` from a program to its workers and back. No upstream code is
copied. Bun hands them from thread to thread inside one process. Here a worker is a process of its own, and only
the page can give one Worker what another one has.

## How it works

- **A message has two parts.** Its text goes through the pipe between parent and worker, as every message does. The
  line says how many objects belong to it, and those go over the port that the kernel gives the adapter
  (`connect` of `registerAdapter`). Both keep their order, so whoever reads such a line takes the next objects.
  Until they are there, the lines behind it wait in the pipe.
- **The page passes them on** (`page.ts`), from a parent to its child or from a child to its parent, and to nobody
  else. Whose child a program is, it takes from the kernel. A message to a worker further away goes from one to
  the next, as its text does.
- **The page keeps nothing**, apart from objects for a worker that hasn't connected yet. They go when it connects,
  when its parent gives it up, or when the parent ends. Everything else belongs to the message that it came with:
  when a port closes or a message can't be read, the browser collects the objects with it.
- **An `exec` keeps the process**, but not what ran in it. Only the first program of a process can be a worker, and
  what runs there later gets and sends nothing.
- **When a sender is killed**, the page says so after what it has got from it. A message whose objects are lost
  becomes a `messageerror` of its port, and the ones behind it come as they should. A worker whose parent was killed
  before it connected hears that at once. So it ends, and doesn't wait for the shared memory of its `workerData`.
- **Nobody can fill the page's memory.** The page counts the messages of a program, and Bun waits before it has more
  than 64 without an answer. A program that doesn't wait is killed. Before a program ends, it waits until the page
  has everything, because Firefox can lose messages of a Worker that is gone.

## Where it is in the runtime

`worker_channel.ts` puts the two parts together, `worker_codec.ts` names the objects in the text by number, and
`worker_threads.ts` opens the way to each worker. A worker's script waits until the objects of `workerData` are
there. Only ports and `workerData` can have shared memory: `structuredClone` of ports, `v8.serialize`,
`BroadcastChannel` and the errors of workers refuse it with `DataCloneError`.

`Atomics.wait` first sends what was posted before it. Otherwise a program would wait for the answer to a message
that is still in its own memory. `receiveMessageOnPort` reads a message to its end when a part of it is there.
esbuild's `transformSync` needs both.

## The limit

A browser gives a Worker a new shared object only in its event loop. A thread that never gets back there can use
all shared memory that it has, but no new one. `receiveMessageOnPort` then throws
`ERR_WORKER_MESSAGE_BACKING_NOT_ATTACHED` and leaves the message where it is.

## Tests

`scripts/worker-shared-objects.test.ts` has the page, the ports and the runtime's own modules together: other
families, `exec`, ends, floods and order. `worker-wasm-objects.test.ts` is about the text, and
`worker-shared-startup.test.ts` about `workerData`. In the browser run `worker-shared-default`,
`shared-buffer-workers`, `worker-shared-sync`, `worker-shared-ends` and `worker-wasm` of `tests/fixtures/`.

`worker-shared-sync/index.ts` has `runCallSync` of `esbuild-wasm@0.25.12`, `lib/main.js`, line 1939. Only types were
added.
`worker-wasm` calls the unmodified `MessageHandler` of `@emnapi/core` `2.0.0-alpha.5`, as Rolldown's binding does.
Its module is assembled from `atomic.wat`.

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
  becomes a `messageerror` of its port, and the ones behind it come as they should.
- **A worker ends with its program.** A thread can't outlive its process, but a process outlives its parent. So a worker
  says to the page that it is one, before its script runs. When the kernel says that its parent has ended, however that was,
  the page ends the worker with the `kill()` of the kernel's `connect`. That works while the worker computes or stands still,
  and its own workers go with it in the same step. A worker whose parent has ended already when it connects is ended at once.
  Children that don't say that they are workers go on. Only a program itself can say it, so nobody can end another one.
- **A post has two halves.** First the message becomes text and what it takes along is given away. Both can fail, and
  then nobody has heard of the message and the sender still has everything. Only after that it goes out and gets its number.
  Chromium and Firefox detach the first buffers of a list before they refuse a later one that belongs to a WebAssembly
  memory. So `web/src/buffer-transfer.ts` knows every such buffer, however a program got it, and refuses it before that.
- **A transferred port that nobody gets is closed.** That is so when its message can't be read, when it comes to a port
  that is closed or closes without reading it, when it waits for one that never comes, and when it is posted through a
  closed port. The first program of the family knows every port
  and its owner. It gets a `retire` for the ports in such a message, tells the other end of each one, and does the same
  with the messages that wait for them. The number of the transfer goes along, so a port that has moved on isn't meant.
- **Nobody can fill the page's memory.** The page counts the messages of a program, and Bun waits before it has more
  than 64 without an answer. A program that doesn't wait is killed. Before a program ends, it waits until the page
  has everything, because Firefox can lose messages of a Worker that is gone.

## Where it is in the runtime

`worker_channel.ts` puts the two parts together, `worker_codec.ts` names the objects in the text by number, and
`worker_threads.ts` opens the way to each worker. A worker's script waits until the objects of `workerData` are
there. They belong to the first line in the pipe, as those of a message belong to theirs. Only ports and `workerData` can have shared memory: `structuredClone` of ports, `v8.serialize`,
`BroadcastChannel` and the errors of workers refuse it with `DataCloneError`.

`Atomics.wait` first sends what was posted before it. Otherwise a program would wait for the answer to a message
that is still in its own memory. `receiveMessageOnPort` reads a message to its end when a part of it is there.
esbuild's `transformSync` needs both.

## Buffers for a worker that stands still

A browser gives a Worker a new shared object only in its event loop. piscina's workers stand in `Atomics.wait` until
their next task comes, and Angular's build sends them a new `SharedArrayBuffer` of 4 bytes with it. So
`ready-buffers.ts` sends them some in advance:

- From its first worker on, a program has a stock of 64 buffers with 4 bytes and 64 with 8, and each worker has them
  too. `new SharedArrayBuffer(4)` answers one of them. The constructor is a `Proxy` around the browser's, which gets
  every other call, and the buffer is the browser's own.
- When a worker has all objects of a message already, the line in the pipe says their numbers and nothing goes over the
  port. Otherwise all of them go the usual way.
- A number is good for one message to each worker. A worker forgets the buffers that were taken and never sent to it,
  except for the last 64, so it never holds more than a few hundred.
- When half of a length is gone, the program sends new ones. They arrive when the worker gets to its event loop.

**The limit:** a thread that never gets back to its event loop can use all shared memory that it has, but no other new
object, and no more than the stock. `receiveMessageOnPort` then throws `ERR_WORKER_MESSAGE_BACKING_NOT_ATTACHED` and
leaves the message where it is.

## Tests

`scripts/worker-shared-objects.test.ts` has the page, the ports and the runtime's own modules together: other
families, `exec`, ends, floods and order. `worker-wasm-objects.test.ts` is about the text, and
`worker-shared-startup.test.ts` about `workerData`. `worker-port-transfers.test.ts` is about posts that are refused and
ports that nobody gets. In the browser run `worker-shared-default`, `worker-ends-with-program`, `worker-port-transfers`, `shared-buffer-workers`, `worker-shared-sync`, `worker-shared-waiting`, `worker-shared-ends` and `worker-wasm` of
`tests/fixtures/`.

`worker-shared-sync/index.ts` has `runCallSync` of `esbuild-wasm@0.25.12`, `lib/main.js`, line 1939. Only types were
added.
`worker-wasm` calls the unmodified `MessageHandler` of `@emnapi/core` `2.0.0-alpha.5`, as Rolldown's binding does.
Its module is assembled from `atomic.wat`.

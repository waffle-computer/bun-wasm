# Worker threads

Class **Host feature**, original adapters. The modules `worker_threads.ts`, `worker_channel.ts`, `worker_codec.ts` and `web_worker.ts` implement messages, port transfers and worker lifecycle using Waffle processes.

Shared buffers, WebAssembly modules and shared memories go [beside the text of a message](user-shared-objects.md). A message is checked before it detaches a buffer, and one that is refused leaves them attached. The sender refuses a text of more than 160 × 2<sup>20</sup> characters, because Firefox can't quote a much longer string, and the receiver has no limit of its own. Long texts and buffers go through the guest's memory in pieces. The first frame that a worker gets has `workerData`, the environment data, the worker's port and any inline source. For a data URL the child decodes the source and keeps the URL in `process.argv[1]`. The child registers inline code as a virtual module before any preload runs. The worker reads that one before its script runs and leaves the rest in the pipe. Its environment only says which worker it is and with which options it was started. A broadcast encodes the clone that the program's own listeners get, so its value is read once. A failed write can recover the result for its exact attempt without sending the frame twice. Tests exercise backpressure, detachment, teardown and message order across Workers.

See [Worker threads](../worker-threads.md) and the [browser adapter](../engine-browser.md).

## A program that replaces the events

A DOM for tests, such as happy-dom, puts its own `Event`, `MessageEvent`, `EventTarget` and `DOMException` over the globals. Bun's native ports, workers and sockets go on with their own classes. `worker_threads.ts`, `web_worker.ts`, `websocket.ts` and the code that copies values (`structured_clone.ts`, `worker_codec.ts`, `value_codec.ts`) therefore take these classes from `internal.web`, and never from the globals. `tests/fixtures/worker-replaced-events` compares this with Bun on Linux. `structuredClone` of a `DOMException` keeps its class, name, message and stack, which the fixture compares too.

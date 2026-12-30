# Worker threads

Class **Host feature**, original adapters. The modules `worker_threads.ts`, `worker_channel.ts`, `worker_codec.ts` and `web_worker.ts` implement messages, port transfers and worker lifecycle using Waffle processes.

Shared buffers, WebAssembly modules and shared memories go [beside the text of a message](user-shared-objects.md). A message is checked before it detaches a buffer, and one that is refused leaves them attached. A failed write can recover the result for its exact attempt without sending the frame twice. Tests exercise backpressure, detachment, teardown and message order across Workers.

See [Worker threads](../worker-threads.md) and the [browser adapter](../engine-browser.md).

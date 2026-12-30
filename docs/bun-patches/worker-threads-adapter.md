# Worker threads

Class **Host feature**, original adapters. The modules `worker_threads.ts`, `worker_channel.ts`, `worker_codec.ts` and `web_worker.ts` implement messages, port transfers and worker lifecycle using Waffle processes.

The [browser object registry](user-shared-objects.md) carries references to shared buffers, WebAssembly modules and shared memories. A port reserves space for a message before it transfers buffers. An unsuccessful reservation leaves them attached. A failed write can recover the result for its exact attempt without sending the frame twice. Tests exercise backpressure, detachment, teardown and message order across Workers.

See [Worker threads](../worker-threads.md) and the [browser adapter](../engine-browser.md).

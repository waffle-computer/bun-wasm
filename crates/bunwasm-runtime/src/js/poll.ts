// What `procPoll` can wait for. Each is a record of two words: its kind, and then the descriptor
// or the process (process_natives.rs).
(function (): BunWasm.Poll {
  "use strict";
  const READABLE = 0;
  const WRITABLE = 1;
  const CHILD_EXIT = 2;
  const record = (kind: number, id: number) => new Uint8Array(Int32Array.of(kind, id).buffer);
  return {
    readable: (fd) => record(READABLE, fd),
    writable: (fd) => record(WRITABLE, fd),
    childExit: (pid) => record(CHILD_EXIT, pid),
    nothing: new Uint8Array(0),
    FOREVER: -1,
  };
})

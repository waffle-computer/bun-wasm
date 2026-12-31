// One read of a terminal, a pipe or a socket. It may say nothing for a long time, and timers and servers go on meanwhile.
(function (internal: BunWasm.Internal) {
  "use strict";
  const { native } = internal;
  const CHUNK_BYTES = 64 * 1024;
  /** What `procRead` answers instead of waiting: EAGAIN of WASI. */
  const WOULD_WAIT = -6;

  /** Calls `deliver` once, with nothing at the end of the input. The answer ends the wait. */
  return function waitForInput(fd: number, deliver: (chunk: Uint8Array<ArrayBuffer> | undefined) => void, fail: (error: unknown) => void): () => void {
    internal.require("net");
    const subscription = internal.require("poll").readable(fd);
    function step() {
      const chunk = native.procRead(fd, CHUNK_BYTES, true);
      if (chunk === WOULD_WAIT) return false;
      if (typeof chunk !== "number") deliver(chunk as Uint8Array<ArrayBuffer>);
      else if (chunk === 0) deliver(undefined);
      else fail(internal.require("process_stdin").readError(chunk));
      return true;
    }
    const waiter = internal.addIoWaiter({ step, ref: true, subscriptions: () => subscription, fail });
    internal.markIoDirty?.();
    return () => internal.removeIoWaiter(waiter);
  };
})

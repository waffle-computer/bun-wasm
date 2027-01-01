// Reads of a terminal, a pipe or a socket. One may say nothing for a long time, and timers and servers go on meanwhile.
(function (internal: BunWasm.Internal) {
  "use strict";
  const { native } = internal;
  const CHUNK_BYTES = 64 * 1024;
  /** What `procRead` answers instead of waiting: EAGAIN of WASI. */
  const WOULD_WAIT = -6;
  /** Of `st_mode`. */
  const KIND_MASK = 0o170000;
  const FileKind = { Pipe: 0o010000, Regular: 0o100000, Socket: 0o140000 } as const;
  const readErrors: Record<number, readonly [string, number | undefined]> = {
    2: ["EACCES", -13], 4: ["EADDRNOTAVAIL", -99], 8: ["EBADF", -9], 21: ["EFAULT", -14], 27: ["EINTR", -4],
    28: ["EINVAL", -22], 29: ["EIO", -5], 31: ["EISDIR", -21], 48: ["ENOMEM", -12],
    52: ["ENOSYS", -38], 58: ["ENOTSUP", -95], 59: ["ENOTTY", -25], 61: ["EOVERFLOW", -75],
    63: ["EPERM", -1], 64: ["EPIPE", -32], 76: ["ENOTCAPABLE", undefined],
  };

  /** `undefined` for a descriptor that is closed. */
  function kindOf(fd: number): number | undefined {
    try {
      return native.fstat(fd).mode & KIND_MASK;
    } catch {
      return undefined;
    }
  }

  function readError(result: number, syscall = "read") {
    const [code, errno] = readErrors[-result] || [`E${-result}`, undefined];
    return Object.assign(new Error(`${syscall} ${code}`), { code, errno, syscall });
  }

  /** What there is now: nothing yet (`undefined`), the end of the input (`null`), or a chunk of it. */
  function takeInput(fd: number): Uint8Array<ArrayBuffer> | null | undefined {
    const chunk = native.procRead(fd, CHUNK_BYTES, true);
    if (typeof chunk !== "number") return chunk as Uint8Array<ArrayBuffer>;
    if (chunk === WOULD_WAIT) return undefined;
    if (chunk === 0) return null;
    throw readError(chunk);
  }

  /** What a waiter for the input subscribes to. */
  function readiness(fd: number): Uint8Array {
    internal.require("net");
    return internal.require("poll").readable(fd);
  }

  /** Calls `deliver` once, with `null` at the end of the input. The answer takes the read back, and nothing is lost. */
  function waitForInput(fd: number, deliver: (chunk: Uint8Array<ArrayBuffer> | null) => void, fail: (error: unknown) => void): () => void {
    const subscription = readiness(fd);
    function step() {
      const chunk = takeInput(fd);
      if (chunk === undefined) return false;
      deliver(chunk);
      return true;
    }
    const waiter = internal.addIoWaiter({ step, ref: true, subscriptions: () => subscription, fail });
    internal.markIoDirty?.();
    return () => internal.removeIoWaiter(waiter);
  }
  return { CHUNK_BYTES, FileKind, kindOf, readError, takeInput, readiness, waitForInput };
})

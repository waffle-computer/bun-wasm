// Node stream behavior over a nonblocking descriptor reader and readiness waiters.
(function (internal: BunWasm.Internal) {
  "use strict";
  const { Boolean } = internal.primordials;
  const native = internal.native;
  const readErrors: Record<number, readonly [string, number | undefined]> = {
    2: ["EACCES", -13], 4: ["EADDRNOTAVAIL", -99], 8: ["EBADF", -9], 21: ["EFAULT", -14], 27: ["EINTR", -4],
    28: ["EINVAL", -22], 29: ["EIO", -5], 31: ["EISDIR", -21], 48: ["ENOMEM", -12],
    52: ["ENOSYS", -38], 58: ["ENOTSUP", -95], 59: ["ENOTTY", -25], 61: ["EOVERFLOW", -75],
    63: ["EPERM", -1], 64: ["EPIPE", -32], 76: ["ENOTCAPABLE", undefined],
  };
  function readError(result: number, syscall = "read") {
    const [code, errno] = readErrors[-result] || [`E${-result}`, undefined];
    return Object.assign(new Error(`${syscall} ${code}`), { code, errno, syscall });
  }
  function makeReader(): BunWasm.ProcessReader {
    const { Readable } = internal.builtin("node:stream");
    const frames = internal.require("resource_frame");
    const subscription = internal.require("poll").readable(0);
    let waiter: BunWasm.IoWaiter | undefined;
    // The pending read's frame: data and end from a read run in the frame that started it, as
    // under Bun. A read requested while one is pending joins it.
    let frame: BunWasm.ResourceFrame | undefined;
    let referenced = true;
    // As in Bun's getStdinStream: a paused stream takes nothing from the descriptor, which a child or the
    // shell may read next. A read that the stream asks for meanwhile starts when something wants input again.
    let owned = false;
    let wanted = false;
    function updateReference() {
      if (waiter) waiter.ref = referenced;
    }
    function step(): boolean {
      if (stream.destroyed) return true;
      const chunk = native.procRead(0, 65536);
      if (chunk === -6) return false; // WASI EAGAIN, wait for descriptor readiness.
      // This read is over; a push may start the next one, with its own waiter and frame.
      const finished = frame;
      waiter = undefined;
      frame = undefined;
      try {
        if (typeof chunk === "number" && chunk < 0) throw readError(chunk);
        if (typeof chunk === "number") stream.push(null);
        else stream.push(internal.require("buffer").Buffer.from(chunk));
      } finally {
        finished?.release();
      }
      return true;
    }
    function read() {
      if (waiter || stream.destroyed) return;
      if (!owned) {
        wanted = true;
        return;
      }
      internal.require("net");
      frame = frames.capture();
      waiter = internal.addIoWaiter(frame.bind({ step, ref: referenced, subscriptions: () => subscription, fail }));
    }
    function own() {
      if (owned) return;
      owned = true;
      if (!wanted) return;
      wanted = false;
      read();
      internal.markIoDirty?.();
    }
    function disown() {
      owned = false;
      if (!waiter) return;
      internal.removeIoWaiter(waiter);
      frame?.release();
      waiter = undefined;
      frame = undefined;
      wanted = true;
    }
    function fail(error: unknown) {
      waiter = undefined;
      stream.destroy(error);
    }
    function destroy(error: unknown, callback: (error?: unknown) => void) {
      if (waiter) waiter.ref = false;
      const pending = frame;
      frame = undefined;
      try {
        const result = native.procClose(0);
        callback(error ?? (result < 0 ? readError(result) : undefined));
      } finally {
        pending?.release();
      }
    }
    const isTTY = native.isatty(0);
    const readable = new Readable({ read, destroy, highWaterMark: 65536 });
    // As in Bun, where a program asks with `process.stdin instanceof tty.ReadStream`.
    if (isTTY) Object.setPrototypeOf(readable, internal.builtin("node:tty").ReadStream.prototype);
    const { on: listen, read: take, resume: flow } = readable;
    function listenOwning(event: string | symbol, listener: (...args: unknown[]) => void) {
      if (event === "readable") own();
      return listen.call(stream, event, listener);
    }
    const stream = Object.assign(readable, {
      fd: 0,
      isTTY,
      isRaw: false,
      // Input that is no terminal has no such mode, and this changes nothing.
      setRawMode(raw: boolean) {
        if (!stream.isTTY) return stream;
        const result = native.terminalSetRawMode(0, Boolean(raw));
        if (result < 0) throw readError(result, "setRawMode");
        stream.isRaw = Boolean(raw);
        return stream;
      },
      on: listenOwning,
      addListener: listenOwning,
      resume() {
        own();
        return flow.call(stream);
      },
      read(size?: number) {
        const chunk = take.call(stream, size);
        // read(0) only looks, and a stream that pauses calls it too.
        if (size !== 0 && !stream.destroyed) own();
        return chunk;
      },
      ref() { referenced = true; updateReference(); own(); return stream; },
      unref() { referenced = false; updateReference(); return stream; },
    });
    stream.on("pause", () => internal.nextTick(() => {
      if (!stream.readableFlowing) disown();
    }));
    return stream;
  }
  return { makeReader, readError };
})

// The input of a descriptor as a web stream, which is all that reads from it. The one of `Bun.stdin` belongs to everybody who
// reads standard input: process.stdin, readline, `for await (… of console)` and Bun.stdin.stream(). The lock of the stream
// says whose turn it is. See docs/bun-patches/process-stdin-identity.md.
(function (internal: BunWasm.Internal) {
  "use strict";
  type Bytes = Uint8Array<ArrayBuffer>;
  const STDIN = 0;
  const { apply } = Reflect;
  const { CHUNK_BYTES, FileKind, kindOf, readiness, takeInput } = internal.require("live_input");
  const { ReadableStream } = internal.require("streams");
  const { getReader } = ReadableStream.prototype;

  /** As in Bun, which opens /dev/null at its start for a descriptor that is closed, such an input is empty. */
  function takeFrom(fd: number) {
    try {
      return takeInput(fd);
    } catch (error) {
      if ((error as { code?: string }).code === "EBADF") return null;
      throw error;
    }
  }

  /** As in Bun, a file is read from its start, wherever its cursor is, and the cursor stays there. */
  function readerOf(fd: number): () => Bytes | null | undefined {
    if (kindOf(fd) !== FileKind.Regular) return () => takeFrom(fd);
    let position = 0;
    return () => {
      const chunk = internal.native.read(fd, CHUNK_BYTES, position) as Bytes;
      position += chunk.length;
      return chunk.length > 0 ? chunk : null;
    };
  }

  function open(fd: number): BunWasm.InputSource {
    const subscription = readiness(fd);
    const takeNext = readerOf(fd);
    // Bun's source reads on while somebody has the stream, whether or not a read asks for it. So it also finds the end.
    // Once this much waits it stops, and then it is no reason to keep the program alive either.
    const ahead: Bytes[] = [];
    let aheadBytes = 0;
    let isReferenced = true;
    let hasEnded = false;
    let waiter: BunWasm.IoWaiter | undefined;
    let controller: ReadableByteStreamController;
    /** The read of the stream that waits. */
    let settlePull: (() => void) | undefined;

    function finishPull() {
      const settle = settlePull;
      settlePull = undefined;
      settle?.();
    }
    function closeStream() {
      controller.close();
      controller.byobRequest?.respond(0);
    }
    function serve() {
      if (!settlePull) return;
      const chunk = ahead.shift();
      if (chunk) {
        aheadBytes -= chunk.length;
        controller.enqueue(chunk);
      } else if (hasEnded) closeStream();
      else return;
      finishPull();
    }
    /** What comes while nobody has the stream is for a child, the shell or a prompt. */
    const isReading = () => stream.locked && aheadBytes < CHUNK_BYTES;
    function step() {
      if (!isReading()) return false;
      const chunk = takeNext();
      if (chunk === undefined) return false;
      if (chunk === null) hasEnded = true;
      else {
        ahead.push(chunk);
        aheadBytes += chunk.length;
      }
      if (hasEnded) leave();
      serve();
      return hasEnded || "progress";
    }
    function fail(error: unknown) {
      hasEnded = true;
      waiter = undefined;
      controller.error(error);
      finishPull();
    }
    function start() {
      if (hasEnded || waiter) return;
      waiter = internal.addIoWaiter({
        step,
        fail,
        // The only reason why input keeps the program alive.
        get ref() { return isReferenced && isReading(); },
        subscriptions: () => isReading() ? subscription : internal.require("poll").nothing,
      });
    }
    function leave() {
      if (waiter) internal.removeIoWaiter(waiter);
      waiter = undefined;
    }

    const stream = new ReadableStream({
      type: "bytes",
      start(given: ReadableByteStreamController) { controller = given; },
      pull() {
        return new Promise<void>(resolve => {
          settlePull = resolve;
          start();
          serve();
          internal.markIoDirty?.();
        });
      },
      cancel() {
        hasEnded = true;
        ahead.length = aheadBytes = 0;
        leave();
        finishPull();
      },
    }, { highWaterMark: 0 });
    Object.defineProperty(stream, "getReader", {
      value: function (this: ReadableStream, options?: ReadableStreamGetReaderOptions) {
        if (this.locked) throw Object.assign(new TypeError("Invalid state: ReadableStream is locked"), { code: "ERR_INVALID_STATE" });
        const reader = apply(getReader, this, [options]);
        isReferenced = true;
        start();
        internal.markIoDirty?.();
        return reader;
      },
      writable: true, configurable: true,
    });
    return { stream, updateRef(value: boolean) { isReferenced = value; } };
  }

  let standard: BunWasm.InputSource | undefined;
  return { open, standard: () => standard ??= open(STDIN) };
})

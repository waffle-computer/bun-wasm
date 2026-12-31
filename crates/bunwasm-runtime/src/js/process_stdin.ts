// process.stdin, adapted from getStdinStream in Bun's src/js/builtins/ProcessObjectInternals.ts.
// See docs/bun-patches/process-stdin-identity.md.
(function (internal: BunWasm.Internal) {
  "use strict";
  type Reader = ReadableStreamDefaultReader<Uint8Array<ArrayBuffer>>;
  type Read = ReadableStreamReadResult<Uint8Array<ArrayBuffer>>;
  type Listener = (...args: unknown[]) => void;
  const { native } = internal;
  const STDIN = 0;
  const FileKind = { Mask: 0o170000, Pipe: 0o010000, Socket: 0o140000 } as const;

  function isPipeOrSocket(): boolean {
    try {
      const kind = native.fstat(STDIN).mode & FileKind.Mask;
      return kind === FileKind.Pipe || kind === FileKind.Socket;
    } catch {
      return false;
    }
  }
  function openStream(isTTY: boolean): BunWasm.ProcessReader {
    if (isTTY) return new (internal.builtin("node:tty").ReadStream)(STDIN);
    const { ReadStream } = internal.builtin("node:fs") as unknown as { ReadStream: new (path: null, options: object) => BunWasm.ProcessReader };
    return new ReadStream(null, { fd: STDIN, autoClose: false });
  }

  return function makeReader(): BunWasm.ProcessReader {
    const source = internal.require("input_source").standard();
    const isTTY = native.isatty(STDIN);
    const stream = openStream(isTTY);
    const { on: listen, read: take, resume: flow } = stream;
    /** There while this stream owns the input. A child or the shell gets what comes otherwise. */
    let reader: Reader | undefined;
    let wantsRead = false;
    let isUnreferenced = false;
    let isDestroyed = false;
    let hasEnded = false;

    function own() {
      if (hasEnded) return;
      reader ??= source.stream.getReader();
      source.updateRef(!isUnreferenced);
      source.start();
      if (!wantsRead) return;
      wantsRead = false;
      readNext(reader);
    }
    function disown() {
      if (!reader) return;
      source.stop();
      const released = reader;
      // The read that waits is refused, and knows by this that nothing is wrong.
      reader = undefined;
      released.releaseLock();
    }
    function askForMore() {
      if (reader) readNext(reader);
      else wantsRead = true;
    }
    // What a read brings comes in the async context of the read, as in Bun.
    function readNext(from: Reader) {
      void internal.promiseThen(from.read(), result => receive(result), error => {
        if (from === reader) stream.destroy(error);
        else askForMore();
      });
    }
    function receive({ value }: Read) {
      try {
        if (value) return void stream.push(value);
        // Released first: the program can end also when a listener throws or leaves something in the buffer.
        hasEnded = true;
        disown();
        stream.push(null);
      } catch (error) {
        if (value) askForMore();
        internal.nextTick(() => { throw error; });
      }
    }
    function destroyLater() {
      if (isDestroyed) return;
      isDestroyed = true;
      internal.nextTick(() => {
        stream.destroy();
        disown();
      });
    }
    function listenOwning(event: string | symbol, listener: Listener) {
      if (event === "readable") own();
      return listen.call(stream, event, listener);
    }

    Object.assign(stream, {
      fd: STDIN,
      on: listenOwning,
      addListener: listenOwning,
      resume() {
        own();
        return flow.call(stream);
      },
      read(size?: number) {
        const chunk = take.call(stream, size);
        // read(0) only looks, and a stream that pauses calls it too.
        if (size !== 0 && !reader && !isDestroyed) own();
        return chunk;
      },
      _read: askForMore,
    });
    if (isTTY || isPipeOrSocket()) {
      Object.assign(stream, {
        ref() {
          isUnreferenced = false;
          own();
          return stream;
        },
        unref() {
          isUnreferenced = true;
          source.updateRef(false);
          return stream;
        },
      });
    }
    stream.on("resume", () => {
      if (stream.isPaused()) return;
      own();
      stream._undestroy();
      isDestroyed = false;
    });
    stream.on("pause", () => internal.nextTick(() => {
      if (stream.readableFlowing) return;
      stream._readableState.reading = false;
      disown();
    }));
    stream.on("end", destroyLater);
    stream.on("close", destroyLater);
    return stream;
  };
})

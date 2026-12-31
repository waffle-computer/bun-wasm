(function (internal: BunWasm.Internal) {
  "use strict";
  const native = internal.native;
  const chunkSize = 64 * 1024;
  const STDIN = 0;
  const FILE_KIND = 0o170000;
  const REGULAR_FILE = 0o100000;
  type Target = string | number;

  function validateDescriptor(fd: number) {
    const bounds = Number.isInteger(fd) ? ">= 0 && <= 2147483647" : "an integer";
    if (Number.isInteger(fd) && fd >= 0 && fd <= 2147483647) return fd;
    throw Object.assign(new RangeError(`The value of "fd" is out of range. It must be ${bounds}. Received ${fd}`), { code: "ERR_OUT_OF_RANGE" });
  }

  function reader(target: Target, start: number, end: number | undefined, streaming: boolean) {
    start = Math.trunc(start) || 0;
    if (end !== undefined) end = Math.trunc(end) || 0;
    let fd: number | undefined;
    let owned = false;
    let finished = false;
    let position = 0;
    let limit = Infinity;
    let positional = false;
    let skip = 0;

    function close() {
      finished = true;
      if (!owned || fd === undefined) return;
      const descriptor = fd;
      fd = undefined;
      native.close(descriptor);
    }

    function open() {
      if (typeof target === "number") fd = target;
      else { fd = native.open(target, 0); owned = true; }
      const stat = native.fstat(fd);
      const regular = (stat.mode & FILE_KIND) === REGULAR_FILE;
      const sharedCursor = regular && typeof target === "number" && !streaming;
      positional = regular && !sharedCursor;
      const total = regular ? stat.size : Infinity;
      position = start < 0 ? Math.max(total + start, 0) : Math.min(start, total);
      limit = end === undefined ? total : end < 0 ? Math.max(total + end, 0) : Math.min(end, total);
      if (sharedCursor && start !== 0) native.seek(fd, position);
      if (!positional && !sharedCursor) skip = position;
    }

    function next(): Uint8Array<ArrayBuffer> | undefined {
      if (finished) return;
      try {
        if (fd === undefined) open();
        return read();
      } catch (error) {
        close();
        throw error;
      }
    }

    function read(): Uint8Array<ArrayBuffer> | undefined {
      if (fd === undefined) throw new Error("BunFile reader is not open");
      while (skip > 0) {
        const bytes = native.read(fd, Math.min(chunkSize, skip), -1);
        if (!bytes.length) { close(); return; }
        skip -= bytes.length;
      }
      const length = Math.min(chunkSize, Math.max(0, limit - position));
      if (!length) { close(); return; }
      const bytes = native.read(fd, length, positional ? position : -1);
      position += bytes.length;
      if (!bytes.length || position >= limit) close();
      return bytes.length ? bytes : undefined;
    }
    return { next, close };
  }

  function bytes(target: Target, start: number, end: number | undefined) {
    const source = reader(target, start, end, false);
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      for (let chunk = source.next(); chunk !== undefined; chunk = source.next()) {
        chunks.push(chunk);
        total += chunk.length;
      }
    } finally { source.close(); }
    const output = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) { output.set(chunk, offset); offset += chunk.length; }
    return output;
  }

  /** Whether the target is the whole input of a terminal, a pipe or a socket. */
  function isLiveInput(target: Target, start: number, end: number | undefined): boolean {
    return target === STDIN && start === 0 && end === undefined && (native.fstat(STDIN).mode & FILE_KIND) !== REGULAR_FILE;
  }

  const nextInput = () => new Promise<Uint8Array<ArrayBuffer> | undefined>((resolve, reject) => {
    internal.require("live_input")(STDIN, resolve, reject);
  });

  function stream(target: Target, start: number, end: number | undefined) {
    const source = reader(target, start, end, true);
    const { ReadableStream } = internal.require("streams");
    let isLive: boolean | undefined;
    function deliver(controller: ReadableByteStreamController, bytes: Uint8Array<ArrayBuffer> | undefined) {
      if (bytes === undefined) {
        controller.close();
        controller.byobRequest?.respond(0);
        return;
      }
      controller.enqueue(bytes);
    }
    return new ReadableStream({
      type: "bytes",
      pull(controller) {
        isLive ??= isLiveInput(target, start, end);
        if (!isLive) return deliver(controller, source.next());
        return nextInput().then(bytes => deliver(controller, bytes));
      },
      cancel: source.close,
    }, { highWaterMark: 0 });
  }
  return { bytes, stream, validateDescriptor };
})

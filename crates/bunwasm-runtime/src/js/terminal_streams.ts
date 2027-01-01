// What Bun's node:tty builds on: the streams of node:fs. Reading waits for the terminal without stopping the program.
// See docs/bun-patches/readline-input.md.
(function (internal: BunWasm.Internal) {
  "use strict";
  interface FileStream {
    readonly fd: number;
    push(chunk: unknown): boolean;
    destroy(error?: unknown): unknown;
  }
  interface FileStreamClass {
    (this: object, path: unknown, options: object): FileStream;
    readonly prototype: { _destroy(this: FileStream, error: unknown, callback: (error?: unknown) => void): void };
  }
  const fs = internal.builtin("node:fs") as unknown as { readonly ReadStream: FileStreamClass; readonly WriteStream: FileStreamClass };
  const { Buffer } = internal.require("buffer");
  const waits = new WeakMap<object, () => void>();

  function ReadStream(this: object, path: unknown, options: object): void {
    fs.ReadStream.call(this, path, options);
  }
  Object.setPrototypeOf(ReadStream, fs.ReadStream);
  ReadStream.prototype = Object.assign(Object.create(fs.ReadStream.prototype), {
    _read(this: FileStream) {
      waits.set(this, internal.require("live_input").waitForInput(this.fd, chunk => {
        waits.delete(this);
        this.push(chunk && Buffer.from(chunk));
      }, error => this.destroy(error)));
    },
    _destroy(this: FileStream, error: unknown, callback: (error?: unknown) => void) {
      waits.get(this)?.();
      waits.delete(this);
      fs.ReadStream.prototype._destroy.call(this, error, callback);
    },
  });
  // Bun adds what a terminal can do to this prototype, and process.stdout and process.stderr have it as well.
  internal.adoptWriters(fs.WriteStream.prototype);
  return { ReadStream, WriteStream: fs.WriteStream };
})

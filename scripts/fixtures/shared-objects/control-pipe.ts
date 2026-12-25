/** A pipe between two programs of a test. Its answers are what a program gets for a read or a write that doesn't wait. */
const AGAIN = -6;
const NO_READER = -64;
const ENDED = 0;
const CAPACITY = 65_536;

export interface PipeEnd {
  tryRead(into: Uint8Array): number;
  tryWrite(bytes: Uint8Array): number;
  close(): void;
}

/** With `isStuck` the reader never sees a byte or the end, however long it looks. */
export function controlPipe({ isStuck = false } = {}): { readonly read: PipeEnd; readonly write: PipeEnd } {
  const open = { read: true, write: true };
  let waiting = new Uint8Array(0);
  const end = (name: keyof typeof open): PipeEnd => ({
    tryRead(into) {
      if (isStuck) return AGAIN;
      if (!waiting.length) return open.write ? AGAIN : ENDED;
      const count = Math.min(into.length, waiting.length);
      into.set(waiting.subarray(0, count));
      waiting = waiting.slice(count);
      return count;
    },
    tryWrite(bytes) {
      if (!open.read) return NO_READER;
      const count = Math.min(bytes.length, CAPACITY - waiting.length);
      if (!count) return AGAIN;
      waiting = new Uint8Array(Buffer.concat([waiting, bytes.subarray(0, count)]));
      return count;
    },
    close() { open[name] = false; },
  });
  return { read: end("read"), write: end("write") };
}

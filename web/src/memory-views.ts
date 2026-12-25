export interface MemoryViews {
  bytes(): Uint8Array<ArrayBuffer>;
  view(): DataView<ArrayBuffer>;
}

/**
 * Views of all of a program's memory, which isn't shared. When it grows, its buffer is replaced
 * and views of the old one are empty. So ask again after each call into the program.
 */
export function memoryViews(memory: WebAssembly.Memory): MemoryViews {
  let bytes = new Uint8Array(memory.buffer);
  let view = new DataView(memory.buffer);
  const renew = (): void => {
    if (bytes.length > 0) return;
    bytes = new Uint8Array(memory.buffer);
    view = new DataView(memory.buffer);
  };
  return {
    bytes() {
      renew();
      return bytes;
    },
    view() {
      renew();
      return view;
    },
  };
}

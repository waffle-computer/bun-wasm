// `for await (const line of console)`, adapted from Bun's src/js/builtins/ConsoleObject.ts. See
// docs/bun-patches/console-lines.md.
(function (internal: BunWasm.Internal) {
  "use strict";
  const LINE_FEED = 0x0a;
  type Bytes = Uint8Array<ArrayBuffer>;

  return function linesOf(console: object): AsyncGenerator<string> {
    const { stream } = internal.require("input_source").standard();
    const decoder = new TextDecoder("utf-8", { fatal: false });
    // A loop that ends early leaves both to the next one: the rest of its chunk, and the pieces of a line before that.
    let chunk: Bytes | undefined;
    let pieces: Bytes[] = [];

    /** The pieces are joined once, when the line is complete. */
    function completeLine(last: Bytes): string {
      const line = pieces.length > 0 ? internal.concatBytes(pieces.concat([last])) : last;
      pieces = [];
      return decoder.decode(line);
    }
    function takeLine(): string | undefined {
      if (!chunk) return undefined;
      const end = chunk.indexOf(LINE_FEED);
      if (end < 0) {
        pieces.push(chunk);
        chunk = undefined;
        return undefined;
      }
      const last = chunk.subarray(0, end);
      chunk = chunk.subarray(end + 1);
      return completeLine(last);
    }
    async function* linesFrom(reader: ReadableStreamDefaultReader<Bytes>): AsyncGenerator<string> {
      while (true) {
        for (let line = takeLine(); line !== undefined; line = takeLine()) yield line;
        const { done, value } = await reader.read();
        if (done) break;
        chunk = value;
      }
      // Bun answers what follows the last line feed, even when that is nothing.
      const last = pieces.pop();
      if (last) yield completeLine(last);
    }
    async function* ConsoleAsyncIterator(): AsyncGenerator<string> {
      const reader = stream.getReader();
      try {
        yield* linesFrom(reader);
      } finally {
        reader.releaseLock();
      }
    }
    Object.defineProperty(console, Symbol.asyncIterator, { value: ConsoleAsyncIterator, writable: true, enumerable: true, configurable: true });
    return ConsoleAsyncIterator();
  };
})

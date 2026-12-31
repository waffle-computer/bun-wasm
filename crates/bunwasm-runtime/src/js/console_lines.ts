// `for await (const line of console)`, adapted from Bun's src/js/builtins/ConsoleObject.ts. See
// docs/bun-patches/console-lines.md.
(function (internal: BunWasm.Internal) {
  "use strict";
  const LINE_FEED = 0x0a;

  return function linesOf(console: object): AsyncGenerator<string> {
    const stream = Bun.stdin.stream();
    const decoder = new TextDecoder("utf-8", { fatal: false });
    // A loop that ends early leaves the rest of its chunk to the next one.
    let rest: Uint8Array | undefined;

    function takeLine(): string | undefined {
      const end = rest?.indexOf(LINE_FEED) ?? -1;
      if (rest === undefined || end < 0) return undefined;
      const line = rest.subarray(0, end);
      rest = rest.subarray(end + 1);
      return decoder.decode(line);
    }

    async function* ConsoleAsyncIterator(): AsyncGenerator<string> {
      const reader = stream.getReader();
      try {
        while (true) {
          for (let line = takeLine(); line !== undefined; line = takeLine()) yield line;
          const { done, value } = await reader.read();
          if (done) break;
          rest = rest?.length ? internal.concatBytes([rest, value]) : value;
        }
        // Bun answers what follows the last line feed, even when that is nothing.
        if (rest !== undefined) yield decoder.decode(rest);
      } finally {
        reader.releaseLock();
      }
    }
    Object.defineProperty(console, Symbol.asyncIterator, { value: ConsoleAsyncIterator, writable: true, enumerable: true, configurable: true });
    return ConsoleAsyncIterator();
  };
})

// The global alert, confirm and prompt, after Bun's src/runtime/webcore/prompt.rs: a question on the
// standard output, and a line of the standard input that answers it. Loaded with the first call.
(function (internal: BunWasm.Internal) {
  "use strict";
  const { native } = internal;
  const STDIN = 0;
  const Byte = { LineFeed: 0x0a, Return: 0x0d } as const;

  /** The next line without its line feed, or undefined when the input ends before one. */
  function readLine(): string | undefined {
    const fs = internal.builtin("node:fs") as unknown as { readSync(fd: number, bytes: Uint8Array, offset: number, length: number, position: null): number };
    const byte = new Uint8Array(1);
    const line: number[] = [];
    while (fs.readSync(STDIN, byte, 0, 1, null) === 1) {
      if (byte[0] === Byte.LineFeed) return native.utf8Decode(Uint8Array.from(line));
      line.push(byte[0]);
    }
    return undefined;
  }

  function ask(given: readonly unknown[], question: string, fallback: string) {
    native.writeStdout(given.length > 0 ? `${given[0]}${question}` : `${fallback}${question}`);
  }

  function alert(...given: unknown[]): void {
    ask(given, " [Enter] ", "Alert");
    readLine();
  }

  function confirm(...given: unknown[]): boolean {
    ask(given, " [y/N] ", "Confirm");
    return /^y\r?$/i.test(readLine() ?? "");
  }

  function prompt(...given: unknown[]): string | null {
    ask(given, given.length > 1 ? ` [${given[1]}] ` : " ", "Prompt");
    const line = readLine();
    if (line === undefined) return null;
    const answer = line.endsWith("\r") ? line.slice(0, -1) : line;
    if (answer !== "") return answer;
    return given.length > 1 ? given[1] as string : null;
  }

  return { alert, confirm, prompt };
})

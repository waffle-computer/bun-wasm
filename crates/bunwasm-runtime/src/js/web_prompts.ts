// alert(), confirm() and prompt(), adapted from Bun's src/runtime/webcore/prompt.rs. The program waits in them.
// See docs/bun-patches/web-prompts.md.
(function (internal: BunWasm.Internal) {
  "use strict";
  const native = internal.native;
  const STDIN = 0;
  /** Of Bun's `BufferedStdin`, which prompt() has for itself. */
  const BUFFER_BYTES = 4096;
  const Key = { Enter: 0x0a, Return: 0x0d, Yes: 0x79, CapitalYes: 0x59 } as const;
  const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
  const NOTHING = new Uint8Array(0);
  let buffer: Uint8Array = NOTHING;
  let at = 0;

  function readInput(bytes: number): Uint8Array {
    try {
      return native.read(STDIN, bytes, -1);
    } catch {
      return NOTHING;
    }
  }
  /** `undefined` at the end of the input. alert() and confirm() take no more than their line, for whoever reads next. */
  const nextByte = (): number | undefined => readInput(1)[0];
  /** What this has read ahead is the next prompt's. */
  function nextBuffered(): number | undefined {
    if (at === buffer.length) {
      buffer = readInput(BUFFER_BYTES);
      at = 0;
    }
    return buffer[at++];
  }
  function show(text: string) {
    native.writeStdout(text, true);
  }
  /** Leaves out the rest of the line. */
  function skipLine(isEnd: (byte: number) => boolean) {
    for (let byte = nextByte(); byte !== undefined; byte = nextByte()) if (isEnd(byte)) return;
  }
  /** Whether the line ends here, also with `\r\n`. */
  function endsLine(byte: number | undefined): boolean {
    return byte === Key.Enter || (byte === Key.Return && nextByte() === Key.Enter);
  }

  // Bun counts the arguments: `alert(undefined)` shows "undefined".
  function alert(...given: unknown[]): void {
    show(given.length > 0 ? `${String(given[0])} [Enter] ` : "Alert [Enter] ");
    skipLine(byte => byte === Key.Enter);
  }

  function confirm(...given: unknown[]): boolean {
    show(given.length > 0 ? `${String(given[0])} [y/N] ` : "Confirm [y/N] ");
    const first = nextByte();
    if (first === undefined || endsLine(first)) return false;
    if ((first === Key.Yes || first === Key.CapitalYes) && endsLine(nextByte())) return true;
    skipLine(byte => byte === Key.Enter || byte === Key.Return);
    return false;
  }

  function prompt(...given: unknown[]): string | null {
    const hasDefault = given.length > 1;
    const message = given.length > 0 ? `${String(given[0])} ` : "Prompt ";
    show(hasDefault ? `${message}[${String(given[1])}] ` : message);
    const bytes: number[] = [];
    let byte = nextBuffered();
    for (; byte !== undefined && byte !== Key.Enter; byte = nextBuffered()) bytes.push(byte);
    // As in Bun, a line without its end is no answer.
    if (byte === undefined) return null;
    if (bytes.at(-1) === Key.Return) bytes.pop();
    if (bytes.length > 0) return decoder.decode(new Uint8Array(bytes));
    return hasDefault ? given[1] as string : null;
  }

  for (const ask of [alert, confirm, prompt]) Object.defineProperty(ask, "length", { value: 1, configurable: true });
  return { alert, confirm, prompt };
})

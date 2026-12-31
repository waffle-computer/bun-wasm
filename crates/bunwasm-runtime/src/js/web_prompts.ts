// alert(), confirm() and prompt(), adapted from Bun's src/runtime/webcore/prompt.rs. The program waits in them.
// See docs/bun-patches/web-prompts.md.
(function (internal: BunWasm.Internal) {
  "use strict";
  const { native } = internal;
  // Of the runtime, and no methods of arrays: a program may have changed the public ones before it asks.
  const { Object, String, Uint8Array } = internal.bunBuiltinGlobals;
  const STDIN = 0;
  /** Where native.read reads on, instead of a place in a file. */
  const NEXT_BYTES = -1;
  /** Of Bun's `BufferedStdin`, which prompt() has for itself. */
  const BUFFER_BYTES = 4096;
  const Key = { Enter: 0x0a, Return: 0x0d, Yes: 0x79, CapitalYes: 0x59 } as const;
  const NOTHING = new Uint8Array(0);
  let buffer: Uint8Array = NOTHING;
  let at = 0;

  function readInput(bytes: number): Uint8Array {
    try {
      return native.read(STDIN, bytes, NEXT_BYTES);
    } catch {
      return NOTHING;
    }
  }
  /** `undefined` at the end of the input. alert() and confirm() take no more than their line, for whoever reads next. */
  const nextByte = (): number | undefined => readInput(1)[0];
  /** What this has read ahead is the next prompt's. After the end of the input, that asks the terminal again. */
  function nextBuffered(): number | undefined {
    if (at >= buffer.length) {
      buffer = readInput(BUFFER_BYTES);
      at = 0;
    }
    return buffer[at++];
  }
  function textOf(bytes: readonly number[], length: number): string {
    const text = new Uint8Array(length);
    for (let index = 0; index < length; index++) text[index] = bytes[index]!;
    return native.utf8Decode(text);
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
    let length = 0;
    let byte = nextBuffered();
    for (; byte !== undefined && byte !== Key.Enter; byte = nextBuffered()) bytes[length++] = byte;
    // As in Bun, a line without its end is no answer.
    if (byte === undefined) return null;
    if (bytes[length - 1] === Key.Return) length--;
    if (length > 0) return textOf(bytes, length);
    return hasDefault ? given[1] as string : null;
  }

  const asOneParameter = <T extends (...given: unknown[]) => unknown>(ask: T): T => Object.defineProperty(ask, "length", { value: 1, configurable: true });
  return { alert: asOneParameter(alert), confirm: asOneParameter(confirm), prompt: asOneParameter(prompt) };
})

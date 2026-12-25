/** Connects a terminal of the runtime with the one that the page draws. */
import type { RuntimeTerminal } from "waffle";

/** What this needs of an xterm.js `Terminal`. */
export interface Screen {
  readonly cols: number;
  readonly rows: number;
  write(data: string | Uint8Array, done?: () => void): void;
  onData(listener: (data: string) => void): Disposer;
  onResize(listener: (size: { readonly cols: number; readonly rows: number }) => void): Disposer;
}
export interface Disposer { dispose(): void }
type GuestTerminal = Pick<RuntimeTerminal, "output" | "write" | "writable" | "resize">;

/** So many bytes wait in the page to be drawn. After that a program that prints has to wait too. */
const UNDRAWN_BYTES = 256 * 1024;
const encoder = new TextEncoder();

export class TerminalScreen {
  /** Settled when all that the terminal had is on the screen, which is after it was closed. */
  readonly drawn: Promise<void>;
  /** Settled when the terminal has taken all keys so far. */
  private typed: Promise<void> = Promise.resolve();
  private readonly disposers: readonly Disposer[];

  constructor(private readonly terminal: GuestTerminal, private readonly screen: Screen) {
    this.disposers = [
      screen.onData(data => this.type(data)),
      screen.onResize(({ cols, rows }) => terminal.resize(cols, rows)),
    ];
    this.drawn = this.draw();
  }

  /** The same as if somebody had pressed these keys. */
  type(text: string): void {
    this.typed = this.typed.then(() => this.send(encoder.encode(text))).catch(() => {});
  }

  /** Takes no more keys. Output is still drawn until the terminal is closed. */
  release(): void { for (const each of this.disposers) each.dispose(); }

  private async send(bytes: Uint8Array): Promise<void> {
    for (let at = 0; at < bytes.length;) {
      const taken = this.terminal.write(bytes.subarray(at));
      at += taken;
      if (taken === 0) await this.terminal.writable();
    }
  }

  private async draw(): Promise<void> {
    const reader = this.terminal.output.getReader();
    let undrawn = 0;
    let progress = Promise.withResolvers<void>();
    for (let next = await reader.read(); !next.done; next = await reader.read()) {
      const { length } = next.value;
      undrawn += length;
      this.screen.write(next.value, () => {
        undrawn -= length;
        progress.resolve();
      });
      while (undrawn > UNDRAWN_BYTES) {
        progress = Promise.withResolvers();
        await progress.promise;
      }
    }
  }
}

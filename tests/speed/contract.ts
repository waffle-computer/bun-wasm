/** What the page and the script that drives it have in common. */

/** A name for the computer that the browser runs on. For programs in the page, `127.0.0.1` is the page's own system. */
export const REGISTRY_HOST = "outside.test";
export const HOME = "/tmp";

export interface Ran { readonly ms: number; readonly status: number; readonly output: string }

/** What the page has as `speed` once a program can be started. */
export interface SpeedPage {
  write(path: string, text: string): Promise<void>;
  /** Starts Bun and waits for its end. */
  bun(args: readonly string[]): Promise<Ran>;
}

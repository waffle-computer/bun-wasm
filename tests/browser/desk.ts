/** What a session with a program needs of the place where it runs: the terminal of a page, or Bun on Linux. */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { HOME, type Tab } from "./playground/visit.ts";
import { type ScreenText, SHELL_PROMPT } from "./screen.ts";

/** A shell on a terminal, in a home folder of its own. */
export interface Desk {
  readonly home: string;
  /** Enters a line at the prompt, and answers its exit status. */
  submit(line: string): Promise<number>;
  /** Presses keys. */
  type(keys: string): Promise<void>;
  /** Waits until the screen has the text, and answers all of it. */
  shows(text: ScreenText): Promise<string>;
  read(path: string): Promise<string | undefined>;
  write(path: string, text: string): Promise<void>;
}

/** The terminal of the playground. `stepMs` is longer than any step takes, so that only a hang meets it. */
export const deskOf = (tab: Tab, stepMs: number): Desk => ({
  home: HOME,
  async submit(line) {
    await tab.shows(SHELL_PROMPT, stepMs);
    return tab.submit(line);
  },
  type: keys => tab.type(keys),
  shows: text => tab.shows(text, stepMs),
  read: path => tab.read(path),
  write: (path, text) => tab.write(path, text),
});
/** Copies a folder of text files. */
export async function putFiles(desk: Desk, from: string, to: string): Promise<void> {
  const files = readdirSync(from, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile() && !entry.parentPath.includes("node_modules"));
  for (const { parentPath, name } of files) {
    const path = join(parentPath, name);
    await desk.write(`${to}/${relative(from, path)}`, readFileSync(path, "utf8"));
  }
}

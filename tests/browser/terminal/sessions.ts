/**
 * What somebody does with programs that ask questions, on Linux and in the page. After each session the screens have to be the same:
 * `native.ts` writes what Linux shows to `screens/`, and the playground's cases compare with that.
 */
import { join } from "node:path";
import { type Desk, putFiles } from "../desk.ts";
import { SHELL_PROMPT } from "../screen.ts";

/** A desk whose terminal can be made smaller, and that takes pasted text at once. */
export interface TerminalDesk extends Desk {
  resize(cols: number, rows: number): Promise<void>;
  paste(text: string): Promise<void>;
}

export const SIZE = { cols: 80, rows: 40 } as const;
const SMALLER = { cols: 50, rows: 30 } as const;
const SCREENS = join(import.meta.dir, "screens");
const PROGRAMS = join(import.meta.dir, "programs");
const Key = {
  Interrupt: "\x03", End: "\x04", Tab: "\t", Enter: "\r", CutLeft: "\x15", Escape: "\x1b", Rubout: "\x7f",
  Up: "\x1b[A", Down: "\x1b[B", Right: "\x1b[C", Left: "\x1b[D", Home: "\x1b[H", WordLeft: "\x1b[1;5D",
} as const;

type Session = (desk: TerminalDesk) => Promise<void>;
export const terminalSessions: Readonly<Record<string, Session>> = {
  async keys(desk) {
    const left = desk.submit("bun keys.ts; echo status $?");
    await desk.shows({ endsWith: "press true" });
    for (const [keys, says] of [["a", '"a"'], [Key.Up, "up"], ["日", "日"], [Key.Interrupt, "c ctrl"], ["é👍", "👍"], [Key.Enter, "return"], ["q", "status 0"]] as const) {
      await desk.type(keys);
      await desk.shows(says);
    }
    await left;
    // The terminal is as it was: the shell's own `read` shows what is typed.
    const read = desk.submit('read -p "shell? " answer; echo "shell has $answer"');
    await desk.shows({ endsWith: "\nshell?" });
    await desk.type(`typed${Key.Enter}`);
    await read;
  },
  async editing(desk) {
    const left = desk.submit("bun ask.ts; echo status $?");
    await desk.shows({ endsWith: "Name?" });
    // Keys that come together are drawn as pasted text, so each that changes the middle of a line comes alone.
    await desk.type(`Anna Lee${Key.WordLeft}${Key.Left}`);
    await desk.shows("Anna Lee");
    await desk.type(Key.Rubout);
    await desk.shows("Ann Lee");
    await desk.type("e");
    await desk.shows("Anne Lee");
    await desk.type(Key.Home);
    await desk.type("日");
    await desk.shows("日Anne Lee");
    await desk.type(Key.Enter);
    await desk.shows({ endsWith: "Color?" });
    await desk.type(`g${Key.Tab}`);
    await desk.shows({ endsWith: "Color? green" });
    await desk.type(Key.Tab);
    await desk.shows({ endsWith: "greenish\n\nColor? green" });
    await desk.type(Key.Enter);
    await desk.shows({ endsWith: "more than one row of it all?" });
    await desk.paste("this is a text that somebody has pasted, and which is as long as the question");
    await desk.shows("as the question");
    await desk.type(`${Key.Home}`);
    await desk.type("-");
    await desk.shows("? -this");
    await desk.type(Key.Enter);
    await desk.shows({ endsWith: "Again?" });
    await desk.type(`${Key.Up}${Key.Up}${Key.Down}${Key.Up}!${Key.Enter}`);
    await desk.shows({ endsWith: "Stop?" });
    await desk.type(`half${Key.Interrupt}`);
    await desk.shows("status");
    await left;
  },
  async "a shell of its own"(desk) {
    const left = desk.submit("bun shell.ts; echo status $?");
    await desk.shows({ endsWith: "calc>" });
    await desk.paste("one\nthree\n");
    await desk.shows({ endsWith: "5\ncalc>" });
    await desk.type(`ask${Key.Enter}`);
    await desk.shows({ endsWith: "child?" });
    await desk.type(`from here${Key.Enter}`);
    await desk.shows({ endsWith: "child has from here\ncalc>" });
    await desk.type(`${Key.Up}${Key.CutLeft}back${Key.Enter}`);
    await desk.shows({ endsWith: "4\ncalc>" });
    await desk.type(Key.End);
    await desk.shows("bye");
    await left;
  },
  async dialogs(desk) {
    const left = desk.submit("bun dialogs.ts; echo status $?");
    await desk.shows({ endsWith: "Name?" });
    await desk.type(`Anx${Key.Rubout}n${Key.Enter}`);
    await desk.shows({ endsWith: "City? [Haifa]" });
    await desk.type(Key.Enter);
    await desk.shows({ endsWith: "Sure? [y/N]" });
    await desk.type(`y${Key.Enter}`);
    await desk.shows({ endsWith: "Read this. [Enter]" });
    await desk.type(Key.Enter);
    await desk.shows({ endsWith: "Nothing?" });
    await desk.type(Key.End);
    await desk.shows({ endsWith: "And now?" });
    await desk.type(`something${Key.Enter}`);
    await desk.shows({ endsWith: "lines:" });
    await desk.type(`first${Key.Enter}`);
    await desk.shows({ endsWith: "got first" });
    await desk.type(`end${Key.Enter}`);
    await left;
  },
  async "the next program"(desk) {
    for (const [index, way] of ["by itself", "with exit", "with an error", "with a signal", "after destroy", "on another descriptor"].entries()) {
      const left = desk.submit(`bun leaves.ts "${way}" 2> errors; bun next.ts ${index}`);
      await desk.shows({ endsWith: `next ${index}:` });
      await desk.paste(`${way}x${Key.Rubout}\n`);
      await left;
    }
  },
  /** Here the program that ends has not turned the raw mode on itself, or another one had before it. */
  async "after another program"(desk) {
    const lines = ["bun starts.ts 'with SIGTERM'", "bun starts.ts 'with SIGKILL'", "bun starts.ts 'after a time'", "bun stays.ts 300 | bun stays.ts 1200", "bun stays.ts 1200 | bun stays.ts 300", "bun starts.ts 'with SIGTERM' | cat", "bun starts.ts 'with SIGINT' | cat"];
    for (const [index, line] of lines.entries()) {
      const left = desk.submit(`${line}; bun next.ts ${index}`);
      await desk.shows({ endsWith: `next ${index}:` });
      await desk.paste(`line ${index}x${Key.Rubout}\n`);
      await left;
    }
  },
  /** The program that had the raw mode on is gone, and the one that started it goes on. */
  async "a killed child"(desk) {
    const asks = desk.submit("bun starts.ts 'with SIGTERM' asks");
    await desk.shows({ endsWith: "again?" });
    await desk.paste(`yesx${Key.Rubout}\n`);
    await asks;
    const waits = desk.submit("bun starts.ts 'with SIGTERM' waits");
    await desk.shows({ endsWith: "waiting" });
    await desk.type(Key.Interrupt);
    await waits;
    const pages = desk.submit("bun produces.ts | bun pages.ts");
    await desk.shows({ endsWith: "key?" });
    await desk.type("k");
    await pages;
  },
  /** Ctrl+C is a signal again only when the program after the edit has the terminal as the shell left it. */
  async "a program that starts again"(desk) {
    const left = desk.submit("bun --watch --no-clear-screen edited.ts; echo status $?");
    await desk.shows({ endsWith: "first is ready" });
    await desk.type("k");
    await desk.shows("first has");
    await desk.write(`${desk.home}/terminal/edited.ts`, `console.log("second is ready");\n`);
    await desk.shows({ endsWith: "second is ready" });
    await desk.type(Key.Interrupt);
    await left;
  },
  async writers(desk) {
    await desk.submit("bun writers.ts");
  },
  async "a terminal that it opens"(desk) {
    const left = desk.submit("echo piped | bun own.ts; echo status $?");
    await desk.shows({ endsWith: "Here? tick" });
    await desk.type(`yes${Key.Enter}`);
    await left;
  },
  async "another size"(desk) {
    const left = desk.submit("bun size.ts; echo status $?");
    await desk.shows({ endsWith: "Columns:" });
    await desk.resize(SMALLER.cols, SMALLER.rows);
    await desk.shows({ endsWith: `Columns: ${SMALLER.cols}` });
    await desk.type(`and typed${Key.Enter}`);
    await left;
  },
};

/** Answers the whole screen at the end of the session. */
export async function screenAfter(name: string, desk: TerminalDesk): Promise<string> {
  await desk.resize(SIZE.cols, SIZE.rows);
  const folder = `${desk.home}/terminal`;
  await putFiles(desk, PROGRAMS, folder);
  await desk.submit(`cd ${folder} && clear`);
  await terminalSessions[name]!(desk);
  return `${(await desk.shows(SHELL_PROMPT)).trim()}\n`;
}
export const screenFile = (name: string) => Bun.file(join(SCREENS, `${name.replaceAll(" ", "-")}.txt`));

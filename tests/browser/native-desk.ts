/** A shell with this Bun on Linux, on a terminal that is drawn as the page draws its own. */
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type IBuffer, Terminal } from "@xterm/headless";
import { SHELL_START } from "../../web/src/playground/shell.ts";
import type { Desk } from "./desk.ts";

const WAIT_MS = 60_000;
const COLS = 120;
const ROWS = 40;
const OSC_MARKS = 133;

/** A line that needed more than one row is one line, as in `terminalText` of the page. */
function linesOf(buffer: IBuffer): string {
  const rows = Array.from({ length: buffer.length }, (_, y) => buffer.getLine(y)!);
  return rows.reduce((text, row) => `${text}${row.isWrapped ? "" : "\n"}${row.translateToString(true)}`, "").replace("\n", "");
}

export class NativeDesk implements Desk {
  private readonly screen = new Terminal({ cols: COLS, rows: ROWS, allowProposedApi: true, scrollback: 5000 });
  private readonly shell: Bun.Subprocess;
  private status = 0;
  private atPrompt = Promise.withResolvers<number>();

  constructor(readonly home: string, path: string) {
    this.screen.parser.registerOscHandler(OSC_MARKS, mark => this.hear(mark));
    this.shell = Bun.spawn(["bash", "--rcfile", join(home, ".start"), "-i"], {
      cwd: home,
      env: { HOME: home, PATH: `${path}:/usr/bin:/bin`, TERM: "xterm-256color", COLORTERM: "truecolor", LANG: "C.UTF-8" },
      terminal: { cols: COLS, rows: ROWS, data: (_, bytes) => this.screen.write(bytes) },
    });
    this.screen.onData(keys => void this.type(keys));
  }

  private hear(mark: string): boolean {
    const [kind, value] = mark.split(";");
    if (kind === "D") this.status = Number(value);
    if (kind === "A") this.atPrompt.resolve(this.status);
    return true;
  }
  ready(): Promise<number> { return this.atPrompt.promise; }
  async submit(line: string): Promise<number> {
    await this.ready();
    this.atPrompt = Promise.withResolvers();
    await this.type(`${line}\r`);
    return this.ready();
  }
  async type(keys: string): Promise<void> { this.shell.terminal!.write(keys); }
  /** As the page's terminal pastes: the ends of the lines are what Enter sends. */
  paste(text: string): Promise<void> { return this.type(text.replaceAll("\n", "\r")); }
  async resize(cols: number, rows: number): Promise<void> {
    this.screen.resize(cols, rows);
    this.shell.terminal!.resize(cols, rows);
  }

  text(): string { return linesOf(this.screen.buffer.active).trimEnd(); }
  async shows(text: string): Promise<string> {
    const deadline = performance.now() + WAIT_MS;
    while (!this.text().includes(text)) {
      if (performance.now() > deadline) throw new Error(`The terminal never shows ${JSON.stringify(text)}:\n${this.text()}`);
      await Bun.sleep(20);
    }
    return this.text();
  }
  read(path: string): Promise<string | undefined> { return readFile(path, "utf8").catch(() => undefined); }
  async write(path: string, text: string): Promise<void> {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, text);
  }
  async close(): Promise<void> {
    this.shell.kill("SIGHUP");
    await this.shell.exited;
  }
}

/** With a home folder and a PATH of its own, both of which go afterwards. */
export async function onLinux(name: string, use: (desk: NativeDesk) => Promise<void>): Promise<void> {
  const scratch = await mkdtemp(join(tmpdir(), `bun-wasm-${name}-`));
  const [home, programs] = [join(scratch, "home"), join(scratch, "bin")];
  await Promise.all([home, programs].map(path => mkdir(path)));
  await Promise.all(["bun", "bunx", "node"].map(program => symlink(process.execPath, join(programs, program))));
  await writeFile(join(home, ".start"), SHELL_START);
  const desk = new NativeDesk(home, programs);
  try {
    await use(desk);
  } finally {
    await desk.close();
    await rm(scratch, { recursive: true });
  }
}

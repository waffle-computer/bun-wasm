/**
 * The same session with this Bun on Linux, to see what is Pi's own: `bun tests/browser/pi/native.ts [FOLDER]`.
 * It writes what the terminal shows after each step to FOLDER.
 */
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { Terminal } from "@xterm/headless";
import { SHELL_START } from "../../../web/src/playground/shell.ts";
import { type Desk, usePi } from "./session.ts";

const WAIT_MS = 60_000;
const COLS = 120;
const ROWS = 40;
const OSC_MARKS = 133;
const { positionals: [folder] } = parseArgs({ allowPositionals: true });

class NativeDesk implements Desk {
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

  text(): string {
    const { active } = this.screen.buffer;
    return Array.from({ length: active.length }, (_, y) => active.getLine(y)!.translateToString(true)).join("\n").trimEnd();
  }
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

const scratch = await mkdtemp(join(tmpdir(), "bun-wasm-pi-"));
const [home, programs] = [join(scratch, "home"), join(scratch, "bin")];
await Promise.all([home, programs].concat(folder ?? []).map(path => mkdir(path, { recursive: true })));
await Promise.all(["bun", "node"].map(name => symlink(process.execPath, join(programs, name))));
await writeFile(join(home, ".start"), SHELL_START);
const desk = new NativeDesk(home, programs);
const steps: Promise<void>[] = [];
const start = performance.now();
try {
  await usePi(desk, step => {
    console.log(`${step} (${Math.round(performance.now() - start)} ms)`);
    if (folder) steps.push(writeFile(join(folder, `${steps.length + 1}-${step.replaceAll(/\W+/g, "-")}.txt`), `${desk.text()}\n`));
  });
  console.log("PASS");
} finally {
  await Promise.all(steps);
  await desk.close();
  await rm(scratch, { recursive: true });
}

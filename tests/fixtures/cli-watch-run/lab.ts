/** Runs `bun --watch` in a folder of its own and says what it prints, with each edit made while it runs. */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

/** Only the end of a hang. */
const LIMIT_MS = 20_000;
/** For what must not happen. */
const QUIET_MS = 300;

export class Lab {
  readonly folder = mkdtempSync(join(tmpdir(), "watch-run-"));
  private said = "";
  private child: Bun.Subprocess<"pipe", "pipe", "pipe"> | undefined;
  private isOver = false;

  put(file: string, text: string) {
    const path = join(this.folder, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  }

  /** As an editor does that never leaves half a file. */
  replace(file: string, text: string) {
    this.put(`${file}.tmp`, text);
    renameSync(join(this.folder, `${file}.tmp`), join(this.folder, file));
  }

  remove(file: string) {
    rmSync(join(this.folder, file));
  }

  /** Waits for a file of the program, for one whose output may still be on its way. */
  async appears(file: string) {
    const path = join(this.folder, file);
    const end = Date.now() + LIMIT_MS;
    while (!existsSync(path)) {
      if (Date.now() > end) throw new Error(`never wrote ${file}`);
      await Bun.sleep(5);
    }
    // It is there before it has its text.
    await Bun.sleep(20);
    return readFileSync(path, "utf8");
  }

  start(args: readonly string[], env: Record<string, string> = {}) {
    const child = Bun.spawn([process.execPath, ...args], {
      cwd: this.folder, env: { ...process.env, NO_COLOR: "1", ...env }, stdin: "pipe", stdout: "pipe", stderr: "pipe",
    });
    this.child = child;
    this.isOver = false;
    void this.hear(child.stdout);
    void this.hear(child.stderr);
    void child.exited.then(() => { this.isOver = true; });
  }

  private async hear(stream: ReadableStream<Uint8Array>) {
    const decoder = new TextDecoder();
    for await (const bytes of stream) this.said += decoder.decode(bytes, { stream: true });
  }

  /** Waits until the program has said `text` once more since the last time. */
  async hears(text: string) {
    const end = Date.now() + LIMIT_MS;
    while (Date.now() < end) {
      const at = this.said.indexOf(text);
      if (at >= 0) {
        this.said = this.said.slice(at + text.length);
        return;
      }
      await Bun.sleep(5);
    }
    throw new Error(`never said ${JSON.stringify(text)}, but ${JSON.stringify(this.said)}`);
  }

  /** What it says until then is part of the output. After it the program waits in its event loop, where Ctrl+C ends it with status 0. */
  async stays(text = "nothing") {
    this.said = "";
    await Bun.sleep(QUIET_MS);
    const said = this.said.replaceAll(this.folder, "~").trim();
    console.log(`  ${text}: ${said || "quiet"}, ${this.isOver ? "over" : "running"}`);
  }

  type(text: string) {
    this.child?.stdin.write(text);
    void this.child?.stdin.flush();
  }

  signal(name: NodeJS.Signals) {
    this.child?.kill(name);
  }

  async ends() {
    const end = Date.now() + LIMIT_MS;
    while (!this.isOver && Date.now() < end) await Bun.sleep(5);
    console.log(`  ends: ${this.child?.signalCode ?? this.child?.exitCode}`);
  }

  get rest() {
    return this.said;
  }

  async close() {
    if (!this.isOver) this.child?.kill("SIGKILL");
    await this.child?.exited;
    rmSync(this.folder, { recursive: true, force: true });
  }
}

/** Runs each in a lab of its own, or those that the command line names. */
export async function runCases(cases: Readonly<Record<string, (lab: Lab) => Promise<void>>>) {
  const chosen = process.argv.slice(2);
  for (const [name, run] of Object.entries(cases)) {
    if (chosen.length > 0 && !chosen.includes(name)) continue;
    console.log(name);
    const lab = new Lab();
    try {
      await run(lab);
    } catch (error) {
      console.log("  failed:", error instanceof Error ? error.message.replaceAll(lab.folder, "~") : error);
    } finally {
      await lab.close();
    }
  }
}

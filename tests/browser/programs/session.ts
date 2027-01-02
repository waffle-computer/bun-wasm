/** A session with one program: each step is a line for the shell, and what came of it is kept, to compare a page with Bun on Linux. */
import { join } from "node:path";
import type { Previewed } from "../playground/previewed.ts";
import { type Desk, putFiles } from "../desk.ts";

export interface Step {
  readonly name: string;
  readonly line: string;
  readonly status: number;
  /** What it printed, without what differs from run to run. */
  readonly said: string;
  readonly ms: number;
  /** `false` when only its status counts. */
  readonly isCompared?: false;
}
/** What differs between two runs of the same program at the same place. */
const VARIES: readonly (readonly [RegExp, string])[] = [
  // eslint-disable-next-line no-control-regex
  [/\x1b\[[\d;?]*[A-Za-z]/g, ""],
  [/\b\d+(?:\.\d+)?\s?(?:ms|s|seconds)\b/g, "<time>"],
  [/\b\d{1,2}:\d{2}:\d{2}(?:\s?[AP]M)?/g, "<clock>"],
  [/\b\d{1,2}\/\d{1,2}\/\d{4}\b/g, "<day>"],
  [/\(node:\d+\)/g, "(node:<pid>)"],
  [/\[Nest\] \d+/g, "[Nest] <pid>"],
  [/\r/g, ""],
  // Vitest's shares of the whole time.
  [/\((?:[a-z]+ \d+%(?:, )?)+\)/g, "(<shares>)"],
  // Of what a bundler built from a folder with another name.
  [/\bmain\.[\da-f]{8}\./g, "main.<hash>."],
  [/^(Files|Errors): +/gm, "$1: "],
  [/[ \t]+$/gm, ""],
];
const LISTENING_TRIES = 600;
const PROJECTS = join(import.meta.dir, "projects");

export class Session {
  readonly steps: Step[] = [];
  readonly folder: string;
  private readonly said: string;

  constructor(readonly desk: Desk, readonly id: string, private readonly tell: (step: Step) => void, readonly preview?: (port: number) => Promise<Previewed>) {
    this.folder = `${desk.home}/${id}`;
    this.said = `${desk.home}/.said`;
  }

  /** Copies the project and installs what it needs. */
  async install(): Promise<void> {
    await putFiles(this.desk, join(PROJECTS, this.id), this.folder);
    await this.run("install", `cd ${this.folder} && bun install --frozen-lockfile`, { isCompared: false });
    if (this.failed("install")) await this.run("install, not frozen", "bun install", { isCompared: false });
  }
  /** Runs a line, and answers what it printed. `isCompared: false` keeps only its status, for what tells of packages, sizes or places. */
  async run(name: string, line: string, { isCompared = true }: { readonly isCompared?: boolean } = {}): Promise<string> {
    const from = performance.now();
    const status = await this.desk.submit(`{ ${line}\n} > ${this.said} 2>&1`.replaceAll("\n", "; "));
    const said = this.plain(await this.desk.read(this.said) ?? "");
    this.keep({ name, line, status, said: isCompared || status !== 0 ? said : "", ms: Math.round(performance.now() - from), ...(isCompared ? {} : { isCompared }) });
    return said;
  }
  /** Starts a server or a watcher, and waits until its log says this. It is job 1 of the shell. */
  async start(name: string, line: string, says: string): Promise<void> {
    const wait = `n=0; until grep -qF ${JSON.stringify(says)} log.txt; do sleep 0.1; n=$((n+1)); kill -0 $! 2>/dev/null && [ $n -lt ${LISTENING_TRIES} ] || break; done; grep -qF ${JSON.stringify(says)} log.txt || { cat log.txt; false; }`;
    await this.run(name, `{ ${line} > log.txt 2>&1 & } 2>/dev/null; ${wait}`, { isCompared: false });
  }
  /** Waits until the log says it, however often it said other things. */
  logged(name: string, says: string, times = 1): Promise<string> {
    const count = `$(grep -cF ${JSON.stringify(says)} log.txt)`;
    return this.run(name, `n=0; until [ ${count} -ge ${times} ] || [ $n -gt ${LISTENING_TRIES} ]; do sleep 0.1; n=$((n+1)); done; [ ${count} -ge ${times} ] || { cat log.txt; false; }`, { isCompared: false });
  }
  /** Ends job 1 as Ctrl-C or a process manager does, and shows its log. */
  async stop(name: string, signal: "INT" | "TERM" = "TERM", isCompared = true): Promise<void> {
    await this.run(name, `kill -${signal} %1; wait %1; echo "ended with $?"; cat log.txt`, { isCompared });
  }
  /** Uses a program that has the whole terminal. */
  async use(name: string, line: string, hands: (desk: Desk) => Promise<void>): Promise<void> {
    const from = performance.now();
    const left = this.desk.submit(line);
    const problem = await hands(this.desk).then(() => "", (error: unknown) => String(error));
    if (problem) {
      this.keep({ name, line, status: -1, said: problem, ms: Math.round(performance.now() - from) });
      throw new Error(problem);
    }
    this.keep({ name, line, status: await left, said: "", ms: Math.round(performance.now() - from) });
  }
  /** Changes a file of the project, as an editor does. */
  async edit(name: string, file: string, from: string, to: string): Promise<void> {
    const path = `${this.folder}/${file}`;
    const text = await this.desk.read(path) ?? "";
    await this.desk.write(path, text.replace(from, to));
    this.expect(name, text.includes(from));
  }
  /** Whether a step has gone wrong, for a person's way around it. */
  failed(name: string): boolean { return this.steps.find(step => step.name === name)?.status !== 0; }
  /** Something that the step was for, beside what it printed. */
  expect(name: string, isRight: boolean, said = ""): void {
    this.keep({ name, line: "", status: isRight ? 0 : 1, said, ms: 0 });
  }
  private keep(step: Step): void {
    this.steps.push(step);
    this.tell(step);
  }
  private plain(text: string): string {
    return VARIES.reduce((left, [pattern, word]) => left.replace(pattern, word), text.replaceAll(this.desk.home, "~")).trim();
  }
}

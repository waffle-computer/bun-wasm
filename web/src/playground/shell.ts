/**
 * The visitor's shell: bash on a terminal of the runtime, drawn by the page. The page knows what the shell does from
 * the marks that its start file prints (`OSC 133`, as other terminals use them), and so what may run now.
 */
import type { RunningCommand, Runtime, RuntimeTerminal } from "waffle";
import { type Disposer, type Screen, TerminalScreen } from "../terminal-screen";

export const ShellState = {
  /** No prompt yet. */
  Starting: "starting",
  /** It waits at its prompt. */
  Ready: "ready",
  Running: "running",
  /** It ended before its first prompt, so a new one would do the same. */
  Failed: "failed",
  Closed: "closed",
} as const;
export type ShellState = (typeof ShellState)[keyof typeof ShellState];

/** Beside what every terminal needs of it, a shell reads its marks. */
export interface ShellScreen extends Screen {
  readonly parser: { registerOscHandler(id: number, handler: (data: string) => boolean): Disposer };
}

type ShellRuntime = Pick<Runtime, "openTerminal" | "spawn" | "run"> & { readonly filesystem: Pick<Runtime["filesystem"], "readText"> };

export interface ShellOptions {
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
  /** `detail` says why it failed. */
  readonly onState: (state: ShellState, detail?: string) => void;
}

const BASH = "/usr/bin/bash";
export const SHELL_START_FILE = "/etc/bash.bashrc";
const OSC_MARKS = 133;
const Mark = { Prompt: "A", Begin: "C", End: "D" } as const;
const Key = { Interrupt: "\x03", LineEnd: "\x05", DeleteLine: "\x15", Enter: "\r" } as const;
/** In `/proc/<pid>/stat`, counted behind the name of the program, which may contain anything. */
const Stat = { Group: 2, ForegroundGroup: 5 } as const;

/** Bash reads this at its start, before the visitor's own `~/.bashrc`. */
export const SHELL_START = `# The page reads these marks to know when a command begins and ends.
PROMPT_COMMAND='printf "\\033]133;D;%s\\007\\033]133;A;pid=%s\\007" "$?" "$$"'
PS0='\\e]133;C\\a'
PS1='\\[\\e[36m\\]\\w\\[\\e[0m\\] \\$ '
HISTFILE=~/.bash_history
shopt -s checkwinsize histappend
[ -r ~/.bashrc ] && . ~/.bashrc
`;

const isOpen = (state: ShellState): boolean => state !== ShellState.Failed && state !== ShellState.Closed;

export class Shell {
  private current: ShellState = ShellState.Starting;
  /** One shell after the other has it. */
  private readonly terminal: RuntimeTerminal;
  private command: RunningCommand | undefined;
  /** Its process number, which it says with each prompt. */
  private pid: number | undefined;
  private status = 0;
  private submitted: PromiseWithResolvers<number> | undefined;
  private readonly view: TerminalScreen;
  private readonly marks: Disposer;
  private readonly over: Promise<unknown>;

  constructor(private readonly runtime: ShellRuntime, screen: ShellScreen, private readonly options: ShellOptions) {
    const { cols, rows } = screen;
    this.terminal = runtime.openTerminal({ cols, rows });
    this.marks = screen.parser.registerOscHandler(OSC_MARKS, mark => this.hear(mark));
    this.view = new TerminalScreen(this.terminal, screen);
    this.over = Promise.all([this.view.drawn, this.live()]);
  }

  get state(): ShellState { return this.current; }

  /** Runs one line as if the visitor had typed it, and answers its exit status. What they had typed so far goes. */
  submit(line: string): Promise<number> {
    if (this.current !== ShellState.Ready || this.submitted) return Promise.reject(new Error("The shell is busy"));
    const submitted = this.submitted = Promise.withResolvers<number>();
    this.view.type(Key.LineEnd + Key.DeleteLine + line + Key.Enter);
    return submitted.promise;
  }

  /** What Ctrl-C does. */
  interrupt(): void { this.view.type(Key.Interrupt); }

  /** The process group that has the terminal now, when that isn't the shell itself. */
  async foregroundGroup(): Promise<number | undefined> {
    const shell = await this.groupsOf(this.pid);
    return shell && shell.foreground > 0 && shell.foreground !== shell.own ? shell.foreground : undefined;
  }

  /** Whether a process belongs to the command that has the terminal now. */
  async isInForeground(pid: number): Promise<boolean> {
    const [group, foreground] = await Promise.all([this.groupsOf(pid), this.foregroundGroup()]);
    return group !== undefined && group.own === foreground;
  }

  private async groupsOf(pid: number | undefined): Promise<{ own: number; foreground: number } | undefined> {
    const text = pid && await this.runtime.filesystem.readText(`/proc/${pid}/stat`);
    if (!text) return undefined;
    const fields = text.slice(text.lastIndexOf(")") + 1).trim().split(" ");
    return { own: Number(fields[Stat.Group]), foreground: Number(fields[Stat.ForegroundGroup]) };
  }

  /** Ends the running command, whatever it does about an interrupt. */
  async kill(): Promise<void> {
    const group = await this.foregroundGroup();
    if (group === undefined) return;
    await this.runtime.run(BASH, ["-c", `kill -KILL -- -${group}`]);
  }

  /** Ends the shell with all that it has started. */
  async close(): Promise<void> {
    this.change(ShellState.Closed);
    this.view.release();
    this.marks.dispose();
    await this.command?.kill().catch(() => {});
    this.terminal.close();
    await this.over;
  }

  private change(state: ShellState, detail?: string): void {
    if (!isOpen(this.current) || state === this.current) return;
    this.current = state;
    this.options.onState(state, detail);
  }

  private hear(mark: string): boolean {
    const [kind, value = ""] = mark.split(";");
    if (kind === Mark.Begin) this.change(ShellState.Running);
    if (kind === Mark.End) this.status = Number(value);
    if (kind === Mark.Prompt) this.atPrompt(Number(value.replace("pid=", "")));
    return true;
  }

  private atPrompt(pid: number): void {
    this.pid = pid;
    const { submitted } = this;
    this.submitted = undefined;
    this.change(ShellState.Ready);
    submitted?.resolve(this.status);
  }

  /** `exit` gives a new shell, and ends what the old one has left behind, as a closed window does. */
  private async live(): Promise<void> {
    while (isOpen(this.current)) {
      this.pid = undefined;
      const ending = await this.runOnce().catch(String);
      this.submitted?.reject(new Error("The shell has ended"));
      this.submitted = undefined;
      this.change(this.pid ? ShellState.Starting : ShellState.Failed, ending);
    }
  }

  /** Answers how it ended. */
  private async runOnce(): Promise<string> {
    const { terminal, options: { cwd, env } } = this;
    this.command = this.runtime.spawn(BASH, ["--rcfile", SHELL_START_FILE, "-i"], { cwd, env, terminal, onLeaderExit: "stop" });
    const { exit } = await this.command.result;
    return `The shell has ended: ${JSON.stringify(exit)}`;
  }
}

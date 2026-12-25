/** Installs a project's packages and runs its dev script, on one terminal. */
import { ProcessExitKind, type RunningCommand, type Runtime, type RuntimeTerminal } from "waffle";
import { type Screen, TerminalScreen } from "../../web/src/terminal-screen";

export const ServerState = {
  Installing: "installing",
  /** The dev script runs. Whether it serves something is for the network to say. */
  Running: "running",
  Down: "down",
} as const;
export type ServerState = (typeof ServerState)[keyof typeof ServerState];

export interface DevServerOptions {
  readonly env: Readonly<Record<string, string>>;
  /** `detail` says why it is down. */
  readonly onState: (state: ServerState, detail?: string) => void;
  /** An install has failed. Answers whether another try is worth it. */
  readonly installFailed: () => Promise<boolean>;
}
type ServerRuntime = Pick<Runtime, "openTerminal" | "spawn">;

const BUN = "/usr/bin/bun";
const INSTALL = ["install"];
const DEV = ["run", "dev"];
const SUCCESS = "status 0";

export class DevServer {
  private readonly terminal: RuntimeTerminal;
  private readonly view: TerminalScreen;
  private command: RunningCommand | undefined;
  /** Counts starts and stops. A start that isn't the last thing any more ends at its next step. */
  private turn = 0;
  private running: Promise<void> = Promise.resolve();

  constructor(private readonly runtime: ServerRuntime, private readonly screen: Screen, private readonly options: DevServerOptions) {
    this.terminal = runtime.openTerminal({ cols: screen.cols, rows: screen.rows });
    this.view = new TerminalScreen(this.terminal, screen);
  }

  /** Resolves as soon as what ran before has ended. `onState` tells the rest. */
  async start(folder: string): Promise<void> {
    await this.stop();
    const turn = ++this.turn;
    this.running = this.run(folder, turn).catch(error => this.say(turn, ServerState.Down, String(error)));
  }

  /** Ends it with all that it has started. */
  async stop(): Promise<void> {
    this.turn++;
    await this.command?.kill().catch(() => {});
    await this.running;
  }

  async close(): Promise<void> {
    this.view.release();
    await this.stop();
    this.terminal.close();
    await this.view.drawn;
  }

  private say(turn: number, state: ServerState, detail?: string): void {
    if (turn === this.turn) this.options.onState(state, detail);
  }

  private async run(folder: string, turn: number): Promise<void> {
    this.say(turn, ServerState.Installing);
    const installed = await this.install(folder, turn);
    if (turn !== this.turn) return;
    if (installed !== SUCCESS) return this.say(turn, ServerState.Down, `bun install ended with ${installed}`);
    this.say(turn, ServerState.Running);
    this.say(turn, ServerState.Down, `the dev server ended with ${await this.bun(DEV, folder)}`);
  }

  private async install(folder: string, turn: number): Promise<string> {
    for (;;) {
      const ended = await this.bun(INSTALL, folder);
      if (ended === SUCCESS || turn !== this.turn) return ended;
      if (!await this.options.installFailed() || turn !== this.turn) return ended;
    }
  }

  /** Answers how it has ended. */
  private async bun(args: readonly string[], cwd: string): Promise<string> {
    const { terminal, screen, options: { env } } = this;
    screen.write(`\x1b[2m$\x1b[0m bun ${args.join(" ")}\r\n`);
    this.command = this.runtime.spawn(BUN, args, { cwd, env: { ...env, PWD: cwd }, terminal, onLeaderExit: "stop" });
    const { exit } = await this.command.result;
    if (!exit) return "no answer";
    if (exit.kind === ProcessExitKind.START_FAILED) return exit.error;
    return exit.kind === ProcessExitKind.EXITED ? `status ${exit.status}` : `signal ${exit.code}`;
  }
}

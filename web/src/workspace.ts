/** The system of a page: it runs in one tab at a time, and it can start again after it has ended. */
import { type Runtime, VfsError, VfsErrorCode } from "waffle";
import { joinWorkspace, PresenceRole, type PresenceStartup, type PresenceState, type WorkspacePresence, workspaces } from "waffle/workspaces";
import { errorText } from "./startup";
import { RUNTIME_PLACE, startSystem, type SystemOptions } from "./system";

export const WorkspaceState = {
  Starting: "starting",
  /** Another tab has it. */
  Waiting: "waiting",
  Ready: "ready",
  Failed: "failed",
  /** What the browser has saved of it can't be opened. */
  Unreadable: "unreadable",
  /** It ran here, and it doesn't any more. */
  Lost: "lost",
} as const;
export type WorkspaceState = (typeof WorkspaceState)[keyof typeof WorkspaceState];

/** Takes note of what has to be taken back when the system ends, the last thing first. */
export type Undo = (step: () => unknown) => void;

export interface WorkspaceOptions {
  /** Without a name nothing is kept, and each tab has its own. */
  readonly name: string | undefined;
  /** Writes the files that have to be there before programs run. */
  readonly prepare: (files: Runtime["filesystem"], signal?: AbortSignal) => Promise<unknown>;
  readonly attach: (runtime: Runtime, undo: Undo) => Promise<void>;
  readonly onState: (state: WorkspaceState, error?: unknown) => void;
}

const stateOfFailure = (error: unknown): WorkspaceState =>
  error instanceof VfsError && error.code === VfsErrorCode.CorruptDisk ? WorkspaceState.Unreadable : WorkspaceState.Failed;

export class Workspace {
  state: WorkspaceState = WorkspaceState.Starting;
  private presence: WorkspacePresence | undefined;
  private readonly undo: (() => unknown)[] = [];

  constructor(private readonly options: WorkspaceOptions) {}

  start(): void {
    const { name } = this.options;
    if (name === undefined) return void this.open({ filesystem: { storage: "memory" } }).catch(error => this.become(stateOfFailure(error), error));
    this.presence = joinWorkspace(name, { start: startup => this.openKept(name, startup) });
    this.presence.onChange = state => this.presenceChanged(state);
  }

  /** Ends the system, and leaves the workspace to other tabs. */
  async leave(): Promise<void> {
    await this.presence?.leave();
    await this.close();
  }

  /** Deletes what can't be opened. The page has to load again afterwards. */
  async erase(): Promise<void> {
    await this.leave();
    if (this.options.name !== undefined) await workspaces.eraseCorrupt(this.options.name, RUNTIME_PLACE);
  }

  private become(state: WorkspaceState, error?: unknown): void {
    this.state = state;
    this.options.onState(state, error);
  }

  private openKept(name: string, { signal, onStartupStage }: PresenceStartup): Promise<{ dispose(): Promise<void> }> {
    return this.open({ filesystem: { storage: "opfs", name, workspaceOwnership: { onBusy: "wait", signal } }, onStartupStage, signal });
  }

  /** When a part of the start fails, nothing is left of the others. */
  private async open(options: SystemOptions): Promise<{ dispose(): Promise<void> }> {
    const { prepare, attach } = this.options;
    this.become(WorkspaceState.Starting);
    try {
      const runtime = await startSystem(options, files => prepare(files, options.signal));
      this.undo.push(() => runtime.dispose());
      await attach(runtime, step => void this.undo.push(step));
      this.become(WorkspaceState.Ready);
      return { dispose: () => this.close() };
    } catch (error) {
      await this.close();
      throw error;
    }
  }

  private async close(): Promise<void> {
    for (const step of this.undo.splice(0).toReversed()) await Promise.try(step).catch(console.warn);
  }

  private presenceChanged({ role, error }: PresenceState): void {
    if (role === PresenceRole.Follower) return this.become(WorkspaceState.Waiting);
    if (role !== PresenceRole.Ended) return;
    if (this.state === WorkspaceState.Ready) return this.become(WorkspaceState.Lost, error);
    this.become(stateOfFailure(error), error ?? new Error("The start was given up."));
  }
}

/** What to tell the visitor when it is not running here. */
export function workspaceTrouble(state: WorkspaceState, error: unknown): string {
  const reason = error === undefined ? "" : ` ${errorText(error)}`;
  if (state === WorkspaceState.Lost) return `This tab has lost the workspace. Unsaved changes are lost.${reason}`;
  if (state === WorkspaceState.Unreadable) return `This browser's saved copy of the workspace cannot be opened. Start fresh deletes it and opens a new one.${reason}`;
  return reason.trim();
}

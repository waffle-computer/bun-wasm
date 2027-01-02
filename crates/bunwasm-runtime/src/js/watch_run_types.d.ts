declare namespace BunWasm {
  /** The running program under `bun --watch`. */
  interface WatchRun {
    /** Goes on as without `--watch`. */
    stop(): void;
    /** The event loop waits from now on. */
    asleep(): void;
    awake(): void;
  }
  interface Native {
    // Only with `--watch` (watch_run.rs).
    /** Those of the command line. */
    watchOptions(): { readonly keepsScreen: boolean; readonly killSignal?: string };
    /** Readable when `watchHasChanged` may have a new answer. */
    watchDescriptor(): number;
    /** Whether a loaded file has changed since the last call. */
    watchHasChanged(): boolean;
    /** Starts the program again, with the channel to its parent if that is open. Comes back only when that fails, and says why. */
    watchRestart(keepsChannel: boolean): string;
    /** From now on Ctrl+C waits for `releaseInterrupt`, unless the program listens for it. Answers whether it does. */
    holdInterrupt(): boolean;
    /** Whether it came since. */
    releaseInterrupt(): boolean;
  }
  interface Internal {
    require(name: "watch_run"): { start(isTest: boolean): WatchRun };
    watchRun?: WatchRun;
    /** The channel to the parent that has started this process with one. */
    parentChannel?: Pick<ChildIpc, "isWhole">;
    /** Waits for the end of the workers that `finalizeWorkerChildren` has ended. */
    collectWorkerChildren?: () => void;
    /** Set while the listeners run that a restart calls: the end of the process is then only that of the program. */
    replaceProgram?: () => never;
  }
  interface WatchedProcess extends NodeEmitter { readonly env: Readonly<Record<string, string | undefined>> }
  interface WatchInternal extends Omit<Internal, "builtin" | "printError" | "native"> {
    readonly native: Native & { sleep(ms: number): void };
    builtin(name: "node:os"): { readonly constants: { readonly signals: Readonly<Record<string, number>> } };
    printError(error: unknown, versionLine?: boolean): void;
  }
}

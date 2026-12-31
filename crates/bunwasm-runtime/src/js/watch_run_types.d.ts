declare namespace BunWasm {
  /** The running program under `bun --watch`. */
  interface WatchRun {
    /** Goes on as without `--watch`. */
    stop(): void;
    /** `error` has ended the program. If that is for want of a module, it starts again when the module is there. */
    failed(error: unknown): void;
    /** The event loop waits from now on. */
    asleep(): void;
    awake(): void;
  }
  interface Native {
    // Only with `--watch` (watch_run.rs).
    /** Readable when `watchHasChanged` may have a new answer. */
    watchDescriptors(): number[];
    /** Whether a loaded file has changed since the last call, or a module that was missing is there. */
    watchHasChanged(): boolean;
    /** Watches for a module that was missing. */
    watchFor(specifier: string, referrer: string): void;
    /** Starts the program again. Comes back only when that fails, and says why. */
    watchRestart(): string;
    /** From now on Ctrl+C waits for `releaseInterrupt`, unless the program listens for it. Answers whether it does. */
    holdInterrupt(): boolean;
    /** Whether it came since. */
    releaseInterrupt(): boolean;
  }
  interface Internal {
    require(name: "watch_run"): { start(flags: readonly string[], isTest: boolean): WatchRun };
    watchRun?: WatchRun;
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

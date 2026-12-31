/**
 * `bun --watch`: when a file changes that the program has loaded, the process starts it again as a new
 * program (docs/watch-run.md). The runtime knows the files and hears of them (watch_run.rs). What a user
 * sees of a restart is Bun's: hot_reloader.rs, `reload_process` in util.rs.
 */
(function (internal: BunWasm.WatchInternal) {
  "use strict";
  const native = internal.native;
  const poll = internal.require("poll");
  const pretty = internal.require("pretty_output");

  /** An editor may write a file in several steps, so a restart waits until there is nothing new for so long. */
  const SETTLED_MS = 20;
  const MOST_LOOKS = 25;
  const CLEAR = "\u001b[2J\u001b[3J\u001b[H";
  const KEEP_SCREEN = "--no-clear-screen";
  const KEEPS_SCREEN = "BUN_CONFIG_NO_CLEAR_TERMINAL_ON_RELOAD";
  const KILL_SIGNAL = "--watch-kill-signal";
  const DEFAULT_SIGNAL = { name: "SIGTERM", number: 15 } as const;
  const FAILED = 1;

  function valueOf(flags: readonly string[], name: string): string | undefined {
    const at = flags.lastIndexOf(name);
    if (at >= 0) return flags[at + 1];
    return flags.filter(flag => flag.startsWith(`${name}=`)).at(-1)?.slice(name.length + 1);
  }

  /** The signal whose listeners run before a restart. */
  function killSignal(flags: readonly string[]) {
    const given = valueOf(flags, KILL_SIGNAL);
    if (given === undefined) return DEFAULT_SIGNAL;
    const name = given.toUpperCase();
    const number = internal.builtin("node:os").constants.signals[name];
    if (number !== undefined) return { name, number };
    internal.printError(Object.assign(new TypeError(`Unknown signal: ${given}`), { code: "ERR_UNKNOWN_SIGNAL" }));
    return native.exit(FAILED);
  }

  /** `flags` are those of the command line before the program's own. */
  function start(flags: readonly string[], isTest: boolean): BunWasm.WatchRun {
    const process = globalThis.process as unknown as BunWasm.WatchedProcess;
    const signal = killSignal(flags);
    const keepsScreen = flags.includes(KEEP_SCREEN) || pretty.isTruthy(process.env[KEEPS_SCREEN] ?? "");
    let isHeld = false;

    function clearScreen() {
      if (keepsScreen || !pretty.stdout) return;
      if (pretty.stderr) native.writeStderr(CLEAR);
      native.writeStdout(CLEAR);
    }

    /** Never returns. */
    function replace(): never {
      internal.replaceProgram = undefined;
      clearScreen();
      internal.finalizeWorkerChildren?.();
      const why = native.watchRestart();
      native.writeStderr(`error: --watch can't start the program again: ${why}\n`);
      return native.exit(FAILED);
    }

    function restart() {
      for (let looks = 0; looks < MOST_LOOKS; looks++) {
        native.sleep(SETTLED_MS);
        if (!native.watchHasChanged()) break;
      }
      // A listener that ends the process only ends this program.
      internal.replaceProgram = replace;
      try {
        if (process.listenerCount(signal.name) > 0) process.emit(signal.name, signal.name, signal.number);
      } catch (error) {
        if (internal.exitStarted) throw error;
        internal.printError(error, false);
      }
      replace();
    }

    const waiter: BunWasm.IoWaiter = {
      ref: false,
      watch: true,
      permanent: true,
      step() {
        if (native.watchHasChanged()) restart();
        return false;
      },
      fail(error) { throw error; },
      subscriptions: () => internal.concatBytes(native.watchDescriptors().map(poll.readable)),
    };
    // It brings the waiters of the event loop.
    internal.require("net");
    internal.addIoWaiter(waiter);

    return {
      stop() {
        internal.removeIoWaiter(waiter);
        internal.watchRun = undefined;
      },
      failed(error) {
        if (error === null || typeof error !== "object" || !("specifier" in error) || !("referrer" in error)) return;
        const { specifier, referrer } = error;
        if (typeof specifier !== "string" || typeof referrer !== "string") return;
        native.watchFor(specifier, referrer);
        internal.markIoDirty?.();
      },
      // Bun ends with status 0 on Ctrl+C. While the program computes, nobody would ask for the signal, so
      // that it then ends the process by itself.
      asleep() {
        if (!isTest) isHeld = native.holdInterrupt();
      },
      awake() {
        if (!isHeld) return;
        isHeld = false;
        if (!native.releaseInterrupt()) return;
        internal.finalizeWorkerChildren?.();
        native.exit(0);
      },
    };
  }

  return { start };
})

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
  const KEEPS_SCREEN = "BUN_CONFIG_NO_CLEAR_TERMINAL_ON_RELOAD";
  const DEFAULT_SIGNAL = { name: "SIGTERM", number: 15 } as const;
  const FAILED = 1;

  /** The signal whose listeners run before a restart. */
  function killSignal(given: string | undefined) {
    if (given === undefined) return DEFAULT_SIGNAL;
    const name = given.toUpperCase();
    const number = internal.builtin("node:os").constants.signals[name];
    if (number !== undefined) return { name, number };
    internal.printError(Object.assign(new TypeError(`Unknown signal: ${given}`), { code: "ERR_UNKNOWN_SIGNAL" }));
    return native.exit(FAILED);
  }

  function settle() {
    for (let looks = 0; looks < MOST_LOOKS; looks++) {
      native.sleep(SETTLED_MS);
      if (!native.watchHasChanged()) return;
    }
  }

  function tellListeners(process: BunWasm.WatchedProcess, { name, number }: { name: string; number: number }) {
    try {
      if (process.listenerCount(name) > 0) process.emit(name, name, number);
    } catch (error) {
      if (internal.exitStarted) throw error;
      internal.printError(error, false);
    }
  }

  function start(isTest: boolean): BunWasm.WatchRun {
    const process = globalThis.process as unknown as BunWasm.WatchedProcess;
    const options = native.watchOptions();
    const signal = killSignal(options.killSignal);
    const keepsScreen = options.keepsScreen || pretty.isTruthy(process.env[KEEPS_SCREEN] ?? "");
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
      // The process goes on, so nobody else would collect them.
      internal.collectWorkerChildren?.();
      const why = native.watchRestart(internal.parentChannel?.isWhole === true);
      native.writeStderr(`error: --watch can't start the program again: ${why}\n`);
      return native.exit(FAILED);
    }

    function restart() {
      settle();
      // A listener that ends the process only ends this program.
      internal.replaceProgram = replace;
      tellListeners(process, signal);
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
      subscriptions: () => poll.readable(native.watchDescriptor()),
    };
    // It brings the waiters of the event loop.
    internal.require("net");
    internal.addIoWaiter(waiter);

    return {
      stop() {
        internal.removeIoWaiter(waiter);
        internal.watchRun = undefined;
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

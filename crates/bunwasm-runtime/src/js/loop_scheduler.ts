(function (internal: {
  runTimers(hostActive?: boolean): number; pumpIo(): boolean; pumpSignals(): boolean;
  canPoll(): boolean;
  /** Whether timers that were due, or immediates that were queued, still have to run. */
  callbacksLeft(): boolean;
  /** How many batches of immediates have begun. */
  immediateBatches: number;
}) {
  "use strict";
  const Phase = { Callbacks: 0, Io: 1 } as const;
  type Phase = typeof Phase[keyof typeof Phase];
  /** What runTimers answers when the host shall come back at once. */
  const AGAIN = 0;
  const callbacks = internal.runTimers;
  let phase: Phase = Phase.Callbacks;
  let signalDeferred = false;
  let batchesAtIo = 0;

  // Bun serves I/O once in an iteration: the timers that are due all run first, then the immediates that are
  // queued. A second batch waits for I/O, however few callbacks of the first one were left to run.
  const isIterationOpen = () => internal.immediateBatches - batchesAtIo <= 1 && internal.callbacksLeft();

  /** The I/O of an iteration gets a turn of its own, so the microtasks of the last callback run before it. */
  function afterCallbacks(next: number) {
    signalDeferred = false;
    if (next !== AGAIN) batchesAtIo = internal.immediateBatches; // The host waits for I/O now.
    else if (!isIterationOpen()) phase = Phase.Io;
  }

  internal.runTimers = hostActive => {
    // Entry modules and promise jobs can block after Rust's initial signal poll.
    // Yield once for handler jobs, then let I/O and callbacks make progress even
    // if a handler resends from a microtask. Never enter JS from an engine poll.
    if (!signalDeferred && internal.pumpSignals()) {
      signalDeferred = true;
      return AGAIN;
    }
    if (phase === Phase.Io) {
      phase = Phase.Callbacks;
      batchesAtIo = internal.immediateBatches;
      if ((hostActive || internal.canPoll()) && internal.pumpIo()) return AGAIN;
    }
    let next: number = AGAIN;
    try {
      next = callbacks();
    } finally {
      afterCallbacks(next); // Also after a callback that threw.
    }
    return next;
  };
})

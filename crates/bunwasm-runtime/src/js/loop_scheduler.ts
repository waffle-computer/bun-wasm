(function (internal: {
  runTimers(): number; pumpIo(): boolean; pumpSignals(): boolean; ioPumped?: boolean;
  /** Whether timers that were due, or immediates that were queued, still have to run. */
  callbacksLeft(): boolean;
  /** How many batches of immediates have begun. */
  immediateBatches: number;
}) {
  "use strict";
  const callbacks = internal.runTimers;
  let phase: "callbacks" | "io" = "callbacks";
  let signalDeferred = false;
  let batchesAtIo = 0;

  // Bun serves I/O once in an iteration: the timers that are due all run first, then the immediates that are
  // queued. A second batch waits for I/O, however few callbacks of the first one were left to run.
  const isIterationOpen = () => internal.immediateBatches - batchesAtIo <= 1 && internal.callbacksLeft();

  internal.runTimers = () => {
    // Entry modules and promise jobs can block after Rust's initial signal poll.
    // Yield once for handler jobs, then let I/O and callbacks make progress even
    // if a handler resends from a microtask. Never enter JS from an engine poll.
    if (!signalDeferred && internal.pumpSignals()) {
      signalDeferred = true;
      return 0;
    }
    if (phase === "io") {
      phase = "callbacks";
      internal.ioPumped = true;
      batchesAtIo = internal.immediateBatches;
      if (internal.pumpIo()) return 0;
    }
    const next = callbacks();
    signalDeferred = false;
    if (next !== 0) {
      batchesAtIo = internal.immediateBatches;
      return next;
    }
    if (isIterationOpen()) internal.ioPumped = true;
    else phase = "io";
    return next;
  };
})

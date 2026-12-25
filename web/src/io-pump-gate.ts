// Decides whether a turn of the event loop steps the I/O waiters. A turn that is only passing by,
// between two timers or immediates, does so when something happened since the last time: the
// kernel's news word moved, a waiter was added, or the last step got something done.

export interface IoPumpGate {
  markIoDirty(): void;
  beginPump(force?: boolean): boolean;
  endPump(progressed?: boolean): void;
}

export function createIoPumpGate(news?: Int32Array): IoPumpGate {
  const load = Atomics.load;
  let dirty = true;
  let seen = 0;
  return {
    markIoDirty() {
      dirty = true;
    },
    beginPump(force = false) {
      const now = news ? load(news, 0) : 0;
      if (!force && !dirty && now === seen) return false;
      dirty = false;
      // Read before the step, so that news during it counts for the next turn.
      seen = now;
      return true;
    },
    endPump(progressed = false) {
      if (progressed) dirty = true;
    },
  };
}

// Tells the event loop when the kernel's news word moves. WebKit loses some wake-ups of
// `Atomics.waitAsync`, so this also looks by itself: soon at first, and then less and less often.

// Captured before the program can replace them.
const { load, waitAsync } = Atomics;
const { clearTimeout, setTimeout } = globalThis;
const then = Function.prototype.call.bind(Promise.prototype.then) as (promise: Promise<unknown>, done: () => void) => unknown;

const FIRST_LOOK_MS = 4;
const LAST_LOOK_MS = 250;
const LOOK_GROWTH = 4;

export interface NewsListener {
  /** Calls `onNews` once, after the word is no longer `seen`. Asked again before that, it goes on as it was. */
  listen(seen: number): void;
  stop(): void;
}

export function createNewsListener(word: Int32Array, onNews: () => void): NewsListener {
  /** The wait under way. One that has ended may still get the wake-up that somebody else saw first. */
  let current: { readonly seen: number } | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function end() {
    current = undefined;
    clearTimeout(timer);
  }

  function tell(wait: object) {
    if (wait !== current) return;
    end();
    onNews();
  }

  function lookLater(wait: { readonly seen: number }, ms: number) {
    timer = setTimeout(() => {
      if (load(word, 0) !== wait.seen) return tell(wait);
      lookLater(wait, Math.min(LAST_LOOK_MS, ms * LOOK_GROWTH));
    }, ms);
  }

  return {
    listen(seen) {
      if (current?.seen === seen) return;
      end();
      const wait = { seen };
      current = wait;
      const waiting = waitAsync(word, 0, seen);
      if (!waiting.async) return tell(wait);
      then(waiting.value, () => tell(wait));
      lookLater(wait, FIRST_LOOK_MS);
    },
    stop: end,
  };
}

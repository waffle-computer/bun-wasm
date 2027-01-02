(function () {
  type Completion = { ok: true; status?: string } | { error: unknown };
  type Callback = (...args: unknown[]) => unknown;
  type Finish = (result: Completion) => void;

  function thenable(value: unknown): value is PromiseLike<unknown> {
    if (value === null || (typeof value !== "object" && typeof value !== "function")) return false;
    return typeof Reflect.get(value, "then") === "function";
  }

  /** What ends the test of a done callback, for node:test, which skips a test that is running. */
  const completions = new WeakMap<Function, Finish>();
  /** Ends the test of `done` with this status. One that has already ended keeps its result. */
  const mark = (done: Function, status: string) => completions.get(done)?.({ ok: true, status });

  const doneBody = function __bunwasm_runtime__doneBody(fn: Callback, args: readonly unknown[], finish: Finish) {
    let called = false;
    let bodyComplete = false;
    const complete = () => {
      bodyComplete = true;
      if (called) finish({ ok: true });
    };
    const done = (error?: unknown) => {
      if (called) return;
      called = true;
      if (error !== undefined && error !== null) return finish({ error });
      if (bodyComplete) finish({ ok: true });
    };
    completions.set(done, finish);
    const result = fn(...args.concat([done]));
    if (!thenable(result)) return complete();
    Promise.resolve(result).then(complete, error => finish({ error }));
  };

  const body = function __bunwasm_runtime__body(fn: Callback, args: readonly unknown[], usesDone: boolean, finish: Finish) {
    try {
      if (usesDone) return doneBody(fn, args, finish);
      const result = fn(...args);
      if (!thenable(result)) return finish({ ok: true });
      result.then(() => finish({ ok: true }), error => finish({ error }));
    } catch (error) {
      finish({ error });
    }
  };

  function count(value: unknown, key: string, signature: string) {
    if (value === undefined) return 0;
    if (typeof value !== "number") throw new Error(`${signature}() expects ${key} to be a number`);
    return Number.isNaN(value) ? 0 : Math.min(0xffffffff, Math.max(0, Math.trunc(value)));
  }

  function repeatOptions(options: unknown, signature: string) {
    if (!options || typeof options !== "object") return { retry: 0, repeats: 0 };
    const retry = count(Reflect.get(options, "retry"), "retry", signature);
    const repeatsValue: unknown = Reflect.get(options, "repeats");
    const repeats = count(repeatsValue, "repeats", signature);
    if (retry && repeatsValue !== undefined) throw new Error(`${signature}(): Cannot set both retry and repeats`);
    return { retry, repeats };
  }

  interface Outcome {
    result: { status: string };
    elapsed: number;
    expectCount: number;
  }

  function attemptLabel(retry: number, repeat: number) {
    if (retry) return ` (attempt ${retry + 1})`;
    return repeat ? ` (run ${repeat + 1})` : "";
  }

  const attempts = async function __bunwasm_runtime__attempts<T extends Outcome>(
    policy: { retry: number; repeats: number },
    execute: () => Promise<T>,
    reportFailure: (outcome: T) => void,
  ) {
    let outcome = await execute();
    let retry = 0;
    let repeat = 0;
    let elapsed = outcome.elapsed;
    while (outcome.result.status === "fail" && retry < policy.retry) {
      reportFailure(outcome);
      outcome = await execute();
      elapsed += outcome.elapsed;
      retry++;
    }
    while (outcome.result.status === "pass" && repeat < policy.repeats) {
      outcome = await execute();
      elapsed += outcome.elapsed;
      repeat++;
    }
    return { ...outcome, elapsed, label: attemptLabel(retry, repeat) };
  };

  return { repeatOptions, attempts, body, mark };
})

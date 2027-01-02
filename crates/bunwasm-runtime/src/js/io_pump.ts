(function () {
  "use strict";
  const step = function __bunwasm_runtime__step(waiters: Set<BunWasm.IoWaiter>, waiter: BunWasm.IoWaiter): boolean {
    try {
      const result = waiter.step();
      if (result === true) waiters.delete(waiter);
      return result === true || result === "progress";
    } catch (error) {
      if (!waiter.permanent) waiters.delete(waiter);
      if (!waiter.fail) throw error;
      waiter.fail(error);
      return true;
    }
  };

  /** Steps each waiter once, but none that a step adds. Answers whether anything got done. */
  const stepAll = function __bunwasm_runtime__stepAll(waiters: Set<BunWasm.IoWaiter>): boolean {
    let progressed = false;
    for (const waiter of Array.from(waiters)) progressed = step(waiters, waiter) || progressed;
    return progressed;
  };
  return { stepAll };
})

(function (internal: BunWasm.Internal & { emitBeforeExit(): boolean }) {
  "use strict";
  function print(value: unknown) {
    const text = typeof value === "string" ? value : internal.require("inspect").bunInspect(value);
    internal.native.writeStdout(text + "\n");
  }
  // Other work may settle the entry promise or change an object it refers to.
  // A pending promise alone doesn't keep Bun alive.
  return (result: unknown) => {
    const beforeExit = internal.emitBeforeExit;
    let value = result;
    function rejected(reason: unknown): never {
      internal.emitBeforeExit = beforeExit;
      print(reason);
      throw reason;
    }
    if (internal.native.isPromise(result)) {
      void internal.promiseThen(result as Promise<unknown>, resolved => { value = resolved; }, rejected);
    }
    internal.emitBeforeExit = () => {
      internal.emitBeforeExit = beforeExit;
      print(value);
      return beforeExit();
    };
  };
})

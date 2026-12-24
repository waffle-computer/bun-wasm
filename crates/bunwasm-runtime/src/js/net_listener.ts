(function (internal: BunWasm.Internal) {
  type Waiter = { ref: boolean; step(): boolean | "progress" };
  type Server = {
    listening: boolean;
    _listener: number;
    _referenced?: boolean;
    _starting: Waiter | null;
    _accepting?: Waiter;
    emit(event: string, ...args: unknown[]): unknown;
  };
  type Options = {
    addWaiter(waiter: Waiter): Waiter;
    accept(): Waiter;
  };
  // The listener's callbacks run in the frame current at listen(), as a Node server resource's
  // do. The loop enters every I/O turn at the root frame, so without this the listening and
  // error events and accepted connections would see none. Raw TCP listeners and outbound
  // connections (node_net) bind their waiters the same way.
  function inContext<T extends Waiter>(context: unknown, waiter: T): T {
    const step = waiter.step;
    waiter.step = () => internal.runInContext(context, step, waiter, []) as boolean | "progress";
    return waiter;
  }

  /** Announces with the next turn that the server listens, and takes its clients from then on. */
  function start(server: Server, options: Options): void {
    const context = internal.native.getAsyncContext();
    const listener = server._listener;
    const startup = inContext(context, { ref: true, step() {
      if (server._starting !== startup) return true;
      server._starting = null;
      server.emit("listening");
      // The callback may have closed the server, and made it listen anew.
      if (!server.listening || server._listener !== listener) return true;
      server._accepting = inContext(context, options.accept());
      server._accepting.ref = server._referenced !== false;
      return true;
    } });
    server._starting = startup;
    options.addWaiter(startup);
  }
  return { start, inContext };
})

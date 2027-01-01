// worker_threads.postMessageToThread(), after Bun's src/js/internal/worker/messaging.ts
// (docs/bun-patches/node-worker-messaging.md). Bun gives each thread a port to the main thread; here a
// message takes the route that the main thread already keeps to every worker, and its result comes back the same way.
(function (internal: BunWasm.Internal) {
  "use strict";
  /** A result without an outcome says that the thread isn't there. */
  const Outcome = { Delivered: "delivered", NoListeners: "no-listeners", ListenerError: "listener-error" } as const;
  type Outcome = typeof Outcome[keyof typeof Outcome];
  const EVENT = "workerMessage";
  const Failure = {
    Timeout: "ERR_WORKER_MESSAGING_TIMEOUT",
    SameThread: "ERR_WORKER_MESSAGING_SAME_THREAD",
    Failed: "ERR_WORKER_MESSAGING_FAILED",
    Errored: "ERR_WORKER_MESSAGING_ERRORED",
  } as const;
  const { error, validateNumber } = internal.require("node_checks");

  return function messaging({ Kind, threadId, threadIdOf, route, encode, decode, root, down, hasPrefix, isMissing }: BunWasm.ThreadLinks): BunWasm.ThreadMessaging {
    const waiting = new Map<number, (outcome: unknown) => void>();
    /** On the main thread: the messages that other threads, or this one, still wait for. */
    const unanswered = new Map<string, { source: BunWasm.WorkerRoute; id: unknown; target: BunWasm.WorkerRoute }>();
    const keyOf = (source: BunWasm.WorkerRoute, id: unknown) => `${source.join()}:${id}`;
    const failed = () => error(Failure.Failed, "Error", "The destination thread no longer exists or is not listening for `workerMessage` events.");
    let nextMessage = 0;

    function expectAnswer(body: BunWasm.ThreadMessage, target: BunWasm.WorkerRoute) {
      const source = body.source as BunWasm.WorkerRoute;
      unanswered.set(keyOf(source, body.id), { source, id: body.id, target });
    }

    function answer(body: BunWasm.ThreadMessage) {
      const source = body.path as BunWasm.WorkerRoute;
      unanswered.delete(keyOf(source, body.id));
      down(source, body);
    }

    /** However a thread ended, and however far its code had come: what it has not answered by now gets no other answer. */
    function gone(path: BunWasm.WorkerRoute) {
      for (const { source, id, target } of Array.from(unanswered.values())) {
        if (hasPrefix(target, path)) answer({ kind: Kind.Result, path: source, id });
        else if (hasPrefix(source, path)) unanswered.delete(keyOf(source, id));
      }
    }

    function receive(body: BunWasm.ThreadMessage) {
      root({ kind: Kind.Result, path: body.source, id: body.id, outcome: deliver(decode(body.graph), threadIdOf(body.source as readonly number[])) });
    }

    function deliver(value: unknown, source: number): Outcome {
      const { process } = globalThis;
      const listeners = (process as unknown as BunWasm.ListenerOwner).rawListeners(EVENT);
      if (listeners.length === 0) return Outcome.NoListeners;
      try {
        for (const listener of listeners) Reflect.apply(listener, process, [value, source]);
        return Outcome.Delivered;
      } catch {
        return Outcome.ListenerError;
      }
    }

    function answered(id: number, timeout: number | undefined): Promise<unknown> {
      return new Promise((resolve, reject) => {
        const timer = timeout === undefined || timeout === Infinity ? undefined : internal.realTimers.setTimeout(() => {
          waiting.delete(id);
          reject(error(Failure.Timeout, "Error", "The operation timed out."));
        }, timeout);
        waiting.set(id, outcome => {
          waiting.delete(id);
          if (timer !== undefined) internal.realTimers.clearTimeout(timer);
          resolve(outcome);
        });
      });
    }

    async function postMessageToThread(target: unknown, value: unknown, transferList?: unknown, timeout?: unknown): Promise<void> {
      const [list, limit] = typeof transferList === "number" && timeout === undefined ? [undefined, transferList] : [transferList, timeout];
      if (limit !== undefined) validateNumber(limit, "timeout", 0);
      if (target === threadId) throw error(Failure.SameThread, "Error", "Cannot send a message to the same thread.");
      // Before the value is taken, so what would have gone along stays with the sender, as in Bun.
      if (isMissing(target)) throw failed();
      // A value that can't be copied fails here, before anything waits.
      const graph = encode(value, list);
      const id = nextMessage++;
      const reply = answered(id, limit as number | undefined);
      try {
        root({ kind: Kind.Message, target, source: route, id, graph });
      } catch (failure) {
        waiting.get(id)?.(undefined);
        throw failure;
      }
      const outcome = await reply;
      if (outcome === Outcome.NoListeners || outcome === undefined) throw failed();
      if (outcome === Outcome.ListenerError) throw error(Failure.Errored, "Error", "The destination thread threw an error while processing the message.");
    }

    return {
      postMessageToThread, receive, expectAnswer, answer, gone,
      settle(body) { waiting.get(body.id as number)?.(body.outcome); },
    };
  };
})

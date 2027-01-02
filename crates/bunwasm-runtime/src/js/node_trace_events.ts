// node:trace_events. Nothing here records an event, so a trace would be empty: this is Node's module as
// it is when it was built without tracing. Bun and Node also reject the module in a worker.
(function (internal: BunWasm.Internal) {
  "use strict";
  const unavailable = () => internal.require("node_checks").error("ERR_TRACE_EVENTS_UNAVAILABLE", "Error", "Trace events are unavailable");
  return function load() {
    if (!(globalThis.Bun as unknown as BunWasm.BunNames).isMainThread) throw unavailable();
    return {
      createTracing(_options: unknown): never { throw unavailable(); },
      getEnabledCategories: () => undefined,
    };
  };
})

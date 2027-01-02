// The modules that code of `bun -e`, `bun -p` and `bun -` finds as globals
// (src/jsc/bindings/ExposeNodeModuleGlobals.cpp). Each is loaded when the code first names it.
(function (internal: BunWasm.Internal) {
  "use strict";
  const NODE = [
    "assert", "async_hooks", "child_process", "cluster", "dgram", "diagnostics_channel", "dns", "domain", "events", "fs", "http", "http2",
    "https", "inspector", "net", "os", "path", "perf_hooks", "punycode", "querystring", "readline", "stream", "sys", "timers", "tls",
    "trace_events", "tty", "url", "util", "v8", "vm", "wasi", "worker_threads", "zlib", "constants", "string_decoder", "buffer",
  ];
  const BUN = ["ffi", "sqlite", "jsc"];

  function expose(name: string, specifier: string) {
    const settle = (value: unknown) => {
      Object.defineProperty(globalThis, name, { value, writable: true, enumerable: true, configurable: true });
      return value;
    };
    Object.defineProperty(globalThis, name, {
      get: () => settle(internal.builtin(specifier)), set: settle, enumerable: true, configurable: true,
    });
  }

  for (const name of NODE) expose(name, `node:${name}`);
  for (const name of BUN) expose(name, `bun:${name}`);
})

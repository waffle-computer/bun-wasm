// bun:jsc. A browser shows a program little of its engine, so what asks JavaScriptCore throws; hints to
// its compiler change nothing that a program can see and are taken, as Bun takes them for a function that is never hot.
(function (internal: BunWasm.Internal) {
  "use strict";
  const { native } = internal;
  const { throwers } = internal.require("unsupported");
  const heap = () => native.memoryUsage();

  // Each returns the heap size its collection measured. Every collection here is full.
  function collectHeap(): number {
    const measured = native.gc();
    return typeof measured === "number" ? measured : heap().heapUsed ?? 0;
  }

  // Browsers do not expose per-type cell counts.
  const heapStats = () => ({
    heapSize: heap().heapUsed,
    heapCapacity: heap().heapTotal,
    extraMemorySize: heap().external || 0,
    objectCount: 0,
    protectedObjectCount: 0,
    globalObjectCount: 1,
    protectedGlobalObjectCount: 1,
    objectTypeCounts: {},
    protectedObjectTypeCounts: {},
  });

  // Bun's shape. A guest's resident memory is its linear memory, which never shrinks, so
  // the current size is also the peak, and all of it is committed.
  function memoryUsage() {
    const current = native.linearMemoryBytes();
    return { current, peak: current, currentCommit: current, peakCommit: current, pageFaults: 0 };
  }

  /** Bytes for this process and Bun's own readers here, not JavaScriptCore's format. */
  function serialize(value: unknown, options?: { binaryType?: unknown }) {
    if (options?.binaryType !== undefined && typeof options.binaryType !== "string") throw new TypeError("binaryType must be a string");
    const bytes = internal.require("v8").serialize(value);
    if (options?.binaryType === "nodebuffer") return bytes;
    const shared = new SharedArrayBuffer(bytes.byteLength);
    new Uint8Array(shared).set(bytes);
    return shared;
  }

  const describe = (value: unknown) => String(value);
  function noFTL() {}
  function noInline() {}
  function noOSRExitFuzzing() {}
  function optimizeNextInvocation() {}
  const onlyInJavaScriptCore = throwers("bun:jsc", "a browser does not show its engine", [
    "bytecodeOrderStats", "codeCoverageForFile", "estimateShallowMemoryUsageOf", "generateHeapSnapshotForDebugging", "getRandomSeed", "isRope",
    "numberOfDFGCompiles", "profile", "releaseWeakRefs", "reoptimizationRetryCount", "samplingProfilerStackTraces", "setRandomSeed",
    "startRemoteDebugger", "startSamplingProfiler", "totalCompileTime",
  ]);
  const onlyBetweenTasks = throwers("bun:jsc", "a browser runs its microtasks only when a task ends", ["drainMicrotasks"]);
  const onlyAtStart = throwers("bun:jsc", "a browser fixes the time zone of its page; set TZ before the program starts", ["setTimeZone", "setTimezone"]);

  return {
    callerSourceOrigin: internal.require("caller_origin"),
    gcAndSweep: collectHeap,
    fullGC: collectHeap,
    edenGC: collectHeap,
    heapSize: () => heap().heapUsed,
    heapStats,
    memoryUsage,
    percentAvailableMemoryInUse: () => null,
    getProtectedObjects: () => [],
    describe,
    describeArray: describe,
    jscDescribe: describe,
    jscDescribeArray: describe,
    serialize,
    deserialize: internal.require("v8").deserialize,
    noFTL, noInline, noOSRExitFuzzing, optimizeNextInvocation,
    ...onlyInJavaScriptCore,
    ...onlyBetweenTasks,
    ...onlyAtStart,
  };
})

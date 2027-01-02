# Process memory figures and `process.report`

Class **Port**. No Bun source is copied. The memory figures `process`, `Bun.gc` and `bun:jsc`
report, and `process.report.getReport()`, follow Bun at revision
`9510e74152073d850a18758ca41114d8f214ffa6`:

| Upstream | Behaviour reproduced | Where |
| --- | --- | --- |
| `src/jsc/bindings/BunProcess.cpp` `Process_functionMemoryUsage`, `Process_functionMemoryUsageRSS` | `process.memoryUsage()` has exactly Node's five enumerable numbers. `rss` is the size of the program's linear memory in bytes. Heap counters come from the Worker. | `crates/bunwasm-runtime/src/js/process.ts` |
| `src/jsc/bindings/bindings.cpp` `JSC__VM__runGC`, `src/jsc/modules/BunJSCModule.h` `functionFullGC`, `functionEdenGC`, `functionGCAndSweep` | `Bun.gc()` and `bun:jsc`'s `fullGC`, `edenGC` and `gcAndSweep` request a collection when the browser permits it and report the observable heap size. | `bun.js`, `builtins.js` |
| `BunJSCModule.h` `functionMemoryUsage` | `bun:jsc` `memoryUsage()` returns `current`, `peak`, `currentCommit`, `peakCommit` and `pageFaults`. Linear memory never shrinks and is all committed, so all four sizes are the current resident size | `builtins.js` |
| `BunProcess.cpp` `Process_functionResourceUsage`, `Process_availableMemory` | `resourceUsage().maxRSS` is the peak resident size in kilobytes, the current size for the same reason; `availableMemory()` is the rest of the 4 GiB address space | `process.ts` |
| `BunProcess.cpp` `constructProcessReportObject`, `Process_functionGetReport` | `process.report.getReport()` returns Node's report sections. `javascriptStack.stack` lists the caller's frames as `error.stack` names them, under the message `Error [ERR_SYNTHETIC]: JavaScript Callstack`. `resourceUsage.rss` and `maxRss` are bytes. Sections a guest cannot observe (native stack, libuv handles, CPUs, network interfaces, shared objects) are empty | `crates/bunwasm-runtime/src/js/process_report.ts` |

## Differences from native Bun 1.4.4

The Worker cannot count ArrayBuffers or force a full collection. Unavailable heap counters read zero. The port does not implement `process.report.writeReport()`.

The fixtures `process-memory-report` and `process-wasm-capacity` compare the reported sizes with the program's linear memory. `scripts/runtime-process.test.ts` checks the derived figures with and without a visible JavaScript heap.

## Performance and node:perf_hooks

Upstream: Bun `src/js/node/perf_hooks.ts` (used as it is, through the builtin loader), `src/jsc/bindings/webcore/Performance*.cpp`,
`src/jsc/bindings/JSNodePerformanceHooksHistogram.cpp` and the HdrHistogram_c it calls, revision `a7733435cf40429e3b35c36072769df2052b80f1`.

`performance.ts` makes `performance` and its classes: marks, measures, observers and the timing of the program. The
browser's own objects were in their place before, whose entries, errors and `toJSON` differ from Bun's. `histogram.ts`
is the histogram, with the buckets, percentiles and rounding of HdrHistogram_c.

Local changes: counts are doubles, exact up to 2^53, where the C code has 64-bit integers. Nothing records a resource
timing, which is so in Bun too. The delay of the event loop is measured with the runtime's own interval timer.

`tests/fixtures/perf-hooks-classes` runs the same on Linux.

## Classification

| Patch or source | Class | Change |
| --- | --- | --- |
| [`crates/bunwasm-runtime/src/js/performance.ts`](#performance-and-nodeperf_hooks) | Port | Bun's performance classes in TypeScript. |
| [`crates/bunwasm-runtime/src/js/histogram.ts`](#performance-and-nodeperf_hooks) | Port | HdrHistogram_c's arithmetic and Bun's binding in TypeScript. |

[Ledger scope and pinned revisions](scope.md).

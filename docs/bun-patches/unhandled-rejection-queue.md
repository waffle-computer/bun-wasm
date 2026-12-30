# Rejection events

Class **Host feature**. Original adapter. No upstream source is copied.

The Worker reports promise rejections to the runtime in `web/src/engine-host.js`. The runtime dispatches process events and handles an uncaught rejection through Bun's reporting path. A browser can run microtasks between rejection notifications. The [browser comparison](../engine-browser.md#what-is-inherently-different) describes the ordering difference.

A browser reports a rejection in a task of its own, and in Firefox a turn of the event loop can overtake it. `bun test` has to know the rejections of a file before it runs the first test. `rejectionsReported()` rejects a promise of its own and waits for its report, because the browser reports rejections in order. No listener of the program sees that promise, and none can stop its report. The fixtures are `test-rejection-module-scope` and `test-rejection-listeners`.

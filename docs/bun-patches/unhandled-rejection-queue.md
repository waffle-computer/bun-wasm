# Rejection events

Class **Host feature**. Original adapter. No upstream source is copied.

The Worker reports promise rejections to the runtime in `web/src/engine-host.js`. The runtime dispatches process events and handles an uncaught rejection through Bun's reporting path. A browser can run microtasks between rejection notifications. The [browser comparison](../engine-browser.md#what-is-inherently-different) describes the ordering difference.

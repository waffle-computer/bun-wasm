# Inspection in the Worker

Class **Host feature**. Original adapter. No upstream source is copied.

The adapter in `web/src/engine-host.js` exposes operations on live JavaScript values. `inspect.js` formats these values and parses browser stack text. Where the Worker cannot observe internal state, such as the result of an arbitrary native promise, inspection is partial. See [browser limits](../engine-browser.md#what-is-inherently-different).

# Next ticks and microtasks

Class **Host feature**. The original adapters in `bootstrap.js` and `web/src/engine-host.js` coordinate Bun's tick queue with the Worker's microtasks. The Worker requests a tick when the queue becomes nonempty. The browser can resume an earlier native `await` before the tick. [The scheduler](../../web/src/tick-scheduler.ts) owns the wakeup.

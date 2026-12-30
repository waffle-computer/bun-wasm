// undici takes this function off `performance` while it loads, and calls it when a response has ended.
import assert from "node:assert/strict";
import { performance as fromModule } from "node:perf_hooks";

const { markResourceTiming } = performance;
const timing = { startTime: 1, endTime: 2 };
assert.equal(markResourceTiming(timing, "http://127.0.0.1/", "fetch", globalThis, "", "", 200), undefined);
assert.equal(markResourceTiming(), undefined);
assert.equal(fromModule.markResourceTiming, markResourceTiming);
assert.deepEqual(performance.getEntriesByType("resource"), []);
console.log("marked");

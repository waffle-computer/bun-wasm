import assert from "node:assert/strict";

assert.equal(typeof process.versions.node, "string");
assert.equal(typeof process.versions.bun, "string");
assert.equal(process.versions.v8, undefined);
console.log("Worker reports Bun and Node without inventing a browser version");

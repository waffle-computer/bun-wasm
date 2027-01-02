// Programs turn the cache on in their first line, and must start where there is none.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import module, { constants, createRequire, enableCompileCache, flushCompileCache, getCompileCacheDir } from "node:module";

const { FAILED, ENABLED, ALREADY_ENABLED, DISABLED } = constants.compileCacheStatus;
assert.deepEqual([FAILED, ENABLED, ALREADY_ENABLED, DISABLED], [0, 1, 2, 3]);
for (const wrong of [1, null, { directory: 1 }]) {
  assert.throws(() => enableCompileCache(wrong), { name: "TypeError", code: "ERR_INVALID_ARG_TYPE", message: "cacheDir should be a string" });
}

const refused = "const m = require('node:module'); console.log(m.enableCompileCache('/tmp/cache').status, m.getCompileCacheDir())";
const child = spawnSync(process.execPath, ["-e", refused], { env: { ...process.env, NODE_DISABLE_COMPILE_CACHE: "1" }, encoding: "utf8" });
assert.equal(child.stdout, `${DISABLED} undefined\n`);

const result = enableCompileCache({ directory: "/tmp/cache", portable: true });
assert.equal(result.status === ENABLED, getCompileCacheDir() !== undefined);
if (result.status === FAILED) assert.equal(typeof result.message, "string");
assert.equal(flushCompileCache(), undefined);
assert.equal(module.enableCompileCache, createRequire(import.meta.url)("node:module").enableCompileCache);
console.log("started");

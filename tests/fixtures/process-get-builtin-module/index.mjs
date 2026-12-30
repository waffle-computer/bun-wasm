// Programs that must also load where a built-in module is missing ask for it this way.
import assert from "node:assert/strict";
import fs from "node:fs";
import module from "node:module";
import os from "node:os";

const { getBuiltinModule } = process;
const given = name => {
  try {
    return getBuiltinModule(name);
  } catch (error) {
    console.log(name, error);
  }
};
assert.deepEqual([getBuiltinModule.name, getBuiltinModule.length], ["getBuiltinModule", 1]);
assert.equal(getBuiltinModule("fs"), fs);
assert.equal(getBuiltinModule("node:fs"), fs);
assert.equal(getBuiltinModule("os"), os);
assert.equal(getBuiltinModule("node:process"), process);
assert.equal(getBuiltinModule("module"), module);
assert.equal(getBuiltinModule("bun"), Bun);
// Loading a name with an underscore can print a deprecation, and `trace_events` throws where nothing can trace.
const named = module.builtinModules.filter(name => !name.startsWith("_") && name !== "trace_events");
assert.deepEqual(named.filter(name => !given(name)), []);

for (const name of ["node:nope", "node:fs/", "FS", "", "./index.mjs", "node:sea", "constructor", "internal/util"]) {
  assert.equal(getBuiltinModule(name), undefined, name);
}
for (const wrong of [undefined, null, 1, {}, new String("fs"), Symbol("fs")]) {
  assert.throws(() => getBuiltinModule(wrong), { name: "TypeError", code: "ERR_INVALID_ARG_TYPE" });
}
try {
  getBuiltinModule(1);
} catch (error) {
  console.log(error.message);
}
console.log("found");

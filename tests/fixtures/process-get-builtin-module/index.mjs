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

for (const name of ["test", "node:nope", "node:fs/", "FS", "", "./index.mjs", "node:sea", "constructor", "internal/util"]) {
  assert.equal(getBuiltinModule(name), undefined, name);
}
assert.equal(typeof getBuiltinModule("node:test"), "function");

// `test` without the prefix is a package.
const folder = fs.mkdtempSync(`${os.tmpdir()}/test-package-`);
fs.mkdirSync(`${folder}/node_modules/test`, { recursive: true });
fs.writeFileSync(`${folder}/node_modules/test/index.js`, "module.exports = 'the package';");
const require = module.createRequire(`${folder}/index.js`);
assert.equal(require("test"), "the package");
assert.deepEqual([module.isBuiltin("test"), module.isBuiltin("node:test")], [false, true]);
assert.equal(module.builtinModules.includes("test"), false);
assert.equal(typeof require("node:test"), "function");
fs.rmSync(folder, { recursive: true });

for (const wrong of [undefined, null, 1, {}, new String("fs"), Symbol("fs")]) {
  assert.throws(() => getBuiltinModule(wrong), { name: "TypeError", code: "ERR_INVALID_ARG_TYPE" });
}
try {
  getBuiltinModule(1);
} catch (error) {
  console.log(error.message);
}
console.log("found");

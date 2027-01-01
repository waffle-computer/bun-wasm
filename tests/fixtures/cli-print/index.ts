import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";

const cwd = mkdtempSync(join(process.cwd(), "print-"));
function run(code: string, option = "-p") {
  const { stdout, stderr, exitCode } = Bun.spawnSync([process.execPath, option, code], { cwd });
  assert.equal(exitCode, 0, stderr.toString());
  assert.equal(stderr.length, 0);
  return stdout.toString().trimEnd();
}

try {
  const modules = join(cwd, "node_modules");
  mkdirSync(join(modules, "x"), { recursive: true });
  writeFileSync(join(modules, "x/index.js"), 'module.exports = { answer: 42 };');
  mkdirSync(join(modules, "react"));
  writeFileSync(join(modules, "react/jsx-dev-runtime.js"), 'exports.jsxDEV = (tag, props) => tag + ":" + props.value;');
  writeFileSync(join(cwd, "[eval]"), 'throw new Error("not the virtual entry");');
  const builtin = run('require("node:path")');
  assert.ok(builtin.includes("basename") && builtin.includes("resolve"));
  console.log("builtin");
  for (const code of [
    'require("x")', 'require("node:path").basename("/root/a")',
    'Promise.resolve(42)', 'new Promise(resolve => setTimeout(() => resolve("later"), 1))',
    'new Promise(() => {})', 'undefined', 'const value = 3;',
    '({ get x() { throw new Error("getter ran") } })',
    'console.log("first"); 3; 4; const x = 1;', 'let x = 2; if (x) x * 4;',
    'const __bunwasm_completion = 8; __bunwasm_completion + 1',
    'setTimeout(() => console.log("timer"), 1); "after"',
    'await Promise.resolve("awaited")', 'import { sep } from "node:path"; sep',
    'import "node:path"', 'const n: number = 3; n + 7', '<a value={5 as number} />',
    '"plain string"', 'console.log("last")',
    '"use strict"; 5', '"use strict"; console.log("ran")', 'module.exports = 7',
    'typeof module', 'require.main === module', 'exports.a = 1; exports',
    'module.exports === exports && this === exports', 'x => x', '(class {})', 'export default () => {}',
    'for (let i = 0; i < 4; i++) { if (i == 2) break; i }',
    'try { 1; throw 0 } catch {}',
  ]) console.log(run(code));
  console.log(run('type Answer = number; const n: Answer = 6; console.log(<b value={n} />)', "-e"));
  console.log(run('"use strict"; console.log("ran", require.main === module, typeof exports)', "-e"));
  const status = Bun.spawnSync([process.execPath, "-p", '"use strict"; process.exitCode = 3; "x"'], { cwd });
  console.log(status.exitCode, status.stdout.toString().trimEnd());
  for (const option of ["-p", "-e"]) {
    const bad = Bun.spawnSync([process.execPath, option, "return 5"], { cwd });
    assert.equal(bad.exitCode, 1);
    assert.match(bad.stderr.toString(), /SyntaxError: Return statements are only valid inside functions/);
    console.log(option, "top-level return rejected");
  }
  for (const code of ['Promise.reject(1); 5', 'setTimeout(() => { throw new Error("late") }, 1); 5']) {
    const late = Bun.spawnSync([process.execPath, "-p", code], { cwd });
    assert.ok(late.stderr.length > 0);
    console.log(late.exitCode, late.stdout.toString().trimEnd());
  }
  const failed = Bun.spawnSync([process.execPath, "-p", 'Promise.reject("rejected")'], { cwd });
  assert.equal(failed.exitCode, 1);
  assert.ok(failed.stderr.toString().includes("rejected"));
  console.log(failed.stdout.toString().trimEnd());
} finally {
  rmSync(cwd, { recursive: true, force: true });
}

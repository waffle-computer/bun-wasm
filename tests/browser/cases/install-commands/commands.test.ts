import { afterAll, beforeAll, test } from "bun:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { outcomeOf } from "./command.ts";
import { createRegistry, packageFixture, type Registry, tarEntry } from "./registry.ts";

const scratch = mkdtempSync(join(tmpdir(), "bun-wasm-install-commands-"));
let registry: Registry;
beforeAll(async () => {
  registry = await createRegistry([
    packageFixture("tool", "1.0.0", { bin: "cli.ts" }, undefined, [tarEntry("package/cli.ts", '#!/usr/bin/env bun\nconsole.log("bin-tool");')]),
    packageFixture("@fixture/multiple", "1.0.0", { bin: { zFirst: "first.ts", aSecond: "second.ts" } }, undefined,
      [tarEntry("package/first.ts", '#!/usr/bin/env bun\nconsole.log("first-bin");'), tarEntry("package/second.ts", '#!/usr/bin/env bun\nconsole.log("second-bin");')]),
    packageFixture("invalid-cli", "1.0.0", { bin: { invalid: 42, escape: "../escape.ts", empty: "", zValid: "first.ts", aOther: "second.ts" } }, undefined,
      [tarEntry("package/first.ts", '#!/usr/bin/env bun\nconsole.log("first-valid");'), tarEntry("package/second.ts", '#!/usr/bin/env bun\nconsole.log("second-valid");')]),
    packageFixture("only", "1.0.0", { bin: { actual: "cli.ts" } }, undefined, [tarEntry("package/cli.ts", '#!/usr/bin/env bun\nconsole.log("only-bin");')]),
    packageFixture("@fixture/string", "1.0.0", { bin: "cli.ts" }, undefined, [tarEntry("package/cli.ts", '#!/usr/bin/env bun\nconsole.log("string-bin");')]),
  ]);
});
afterAll(async () => {
  await registry.close();
  rmSync(scratch, { recursive: true, force: true });
});

function project(name: string, files: Record<string, string>): string {
  const cwd = join(scratch, name);
  for (const [name, content] of Object.entries(files)) {
    const file = join(cwd, name);
    mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, content);
  }
  return cwd;
}
/** Beside the registry. */
let settings: Readonly<Record<string, string>> = {};
const run = (cwd: string, ...args: string[]) => outcomeOf(cwd, args, { NPM_CONFIG_REGISTRY: registry.base, ...settings });
async function success(cwd: string, ...args: string[]): Promise<string> {
  const result = await run(cwd, ...args);
  assert.equal(result.code, 0, `${args.join(" ")}\n${result.stderr}`);
  return result.stdout;
}

test("a file of the project goes before a command of a package", async () => {
  const cwd = project("precedence", { "package.json": '{"dependencies":{"tool":"1.0.0"}}', "tool.ts": '#!/usr/bin/env bun\nconsole.log("source-file");' });
  await success(cwd, "install");
  for (const linked of [true, false]) {
    if (!linked) rmSync(join(cwd, "node_modules/.bin"), { recursive: true });
    assert.match(await success(cwd, "run", "tool"), /^source-file\n$/);
    assert.match(await success(cwd, "tool"), /^source-file\n$/);
  }
});

test("a script names a file without its ending", async () => {
  const cwd = project("script", { "package.json": '{"scripts":{"start":"bun src/main"}}', "src/main.ts": '#!/usr/bin/env bun\nconsole.log("expanded-main", process.argv[1].endsWith("/src/main.ts"), import.meta.main);' });
  assert.match(await success(cwd, "run", "start"), /expanded-main true true/);
});

test("a bare name in a script is a command, and a path is a file", async () => {
  const cwd = project("script-command", {
    "package.json": JSON.stringify({ dependencies: { tool: "1.0.0" }, scripts: { bare: "tool", explicit: "./tool", runtime: "bun tool", node: "node tool", path: "PATH=./tools:$PATH path-tool", override: "PATH=./tools tool" } }),
    tool: '#!/usr/bin/env bun\nconsole.log("source-file");',
    "tools/path-tool": '#!/usr/bin/env bun\nconsole.log("path-bin");',
    "tools/tool": `#!${process.execPath}\nconsole.log("path-bin");`,
    "path-tool.ts": 'throw new Error("cwd source must not run");',
  });
  chmodSync(join(cwd, "tool"), 0o755);
  chmodSync(join(cwd, "tools/path-tool"), 0o755);
  chmodSync(join(cwd, "tools/tool"), 0o755);
  await success(cwd, "install");
  for (const linked of [true, false]) {
    if (!linked) rmSync(join(cwd, "node_modules/.bin"), { recursive: true });
    assert.equal((await success(cwd, "run", "bare")).trim(), "bin-tool");
    for (const name of ["explicit", "runtime", "node", "tool"]) assert.equal((await success(cwd, "run", name)).trim(), "source-file");
    assert.equal((await success(cwd, "run", "path")).trim(), "path-bin");
    assert.equal((await success(cwd, "run", "override")).trim(), "path-bin");
  }
});

test("a package with a broken `bin` is passed over", async () => {
  for (const target of [42, "", "../outside.ts", "/outside.ts"]) {
    const cwd = project(`malformed-${String(target).replaceAll("/", "_")}`, {
      "package.json": '{"dependencies":{"tool":"1.0.0"},"scripts":{"start":"tool"}}',
    });
    await success(cwd, "install");
    project(`malformed-${String(target).replaceAll("/", "_")}`, {
      "node_modules/z-bad/package.json": JSON.stringify({ name: "z-bad", bin: { tool: target } }),
    });
    rmSync(join(cwd, "node_modules/.bin"), { recursive: true });
    for (const name of ["tool", "start"]) {
      const result = await run(cwd, "run", name);
      assert.equal(result.code, 0, result.stderr);
      assert.equal(result.stdout.trim(), "bin-tool");
      assert.doesNotMatch(result.stderr, /warn|invalid|malformed/i);
    }
  }
});

test("bun x runs the command that a package has", async () => {
  const cwd = project("bins", { "package.json": '{"dependencies":{"@fixture/multiple":"1.0.0","only":"1.0.0","@fixture/string":"1.0.0"}}' });
  await success(cwd, "install");
  rmSync(join(cwd, "node_modules/.bin"), { recursive: true });
  assert.match(await success(cwd, "x", "--no-install", "@fixture/multiple"), /first-bin/);
  assert.match(await success(cwd, "x", "--no-install", "@fixture/string"), /string-bin/);
  assert.match(await success(cwd, "x", "--no-install", "--package", "@fixture/multiple", "aSecond"), /second-bin/);
  const missing = await run(cwd, "x", "--no-install", "--package", "only", "missing");
  assert.notEqual(missing.code, 0, missing.stdout);
  assert.doesNotMatch(missing.stdout, /only-bin/);
});

test("bun x passes over entries of `bin` that name no file of the package", async () => {
  const cwd = project("invalid-bin", { "package.json": '{"dependencies":{"invalid-cli":"1.0.0"}}' });
  await success(cwd, "install");
  rmSync(join(cwd, "node_modules/.bin"), { recursive: true });
  assert.match(await success(cwd, "x", "--no-install", "invalid-cli"), /first-valid/);
});

test("a script drops an unset variable, and keeps a quoted one as an empty argument", async () => {
  const cwd = project("unset", { "package.json": JSON.stringify({ scripts: { check: 'bun args.ts $BUN_WASM_UNSET_VALUE "${BUN_WASM_UNSET_VALUE}"' } }), "args.ts": 'console.log(JSON.stringify(process.argv.slice(2)));' });
  assert.equal((await success(cwd, "run", "check")).trim(), '[""]');
});

test("bun x runs again without the registry", async () => {
  const cwd = project("cache", { "package.json": '{}' });
  assert.match(await success(cwd, "x", "@fixture/string@1.0.0"), /string-bin/);
  registry.setOffline(true);
  try { assert.match(await success(cwd, "x", "--no-install", "@fixture/string@1.0.0"), /string-bin/); }
  finally { registry.setOffline(false); }
});

test("bun x works where the cache of packages is off", async () => {
  // A host without an install cache still runs `bun x` from its isolated installation,
  // as native Bun does; only archive and packument cache files are not written.
  const cwd = project("cache-off", { "package.json": "{}" });
  settings = { BUN_WASM_INSTALL_CACHE: "off" };
  try {
    assert.match(await success(cwd, "x", "@fixture/string@1.0.0"), /string-bin/);
    assert.deepEqual(readdirSync(join(cwd, "cache")), ["bunx"], "archive or packument cache files were written");
    registry.setOffline(true);
    try { assert.match(await success(cwd, "x", "--no-install", "@fixture/string@1.0.0"), /string-bin/); }
    finally { registry.setOffline(false); }
  } finally { settings = {}; }
});

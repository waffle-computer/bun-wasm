import { afterAll, beforeAll, test } from "bun:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runBun } from "./command.ts";
import { createRegistry, packageFixture, type Registry } from "./registry.ts";

const scratch = mkdtempSync(join(tmpdir(), "bun-wasm-root-overrides-"));
let registry: Registry;
beforeAll(async () => {
  const packages = ["selector-fits", "selector-misses", "@fixture/selected"].flatMap(name => ["0.5.0", "1.0.0", "2.0.0"].map(version => packageFixture(name, version)));
  registry = await createRegistry(packages.concat([
    packageFixture("uses-scoped", "1.0.0", { dependencies: { "@fixture/selected": "^1" } }),
    packageFixture("uses-alias", "1.0.0", { dependencies: { alias: "npm:versioned@latest" } }),
    packageFixture("uses-alias-range", "1.0.0", { dependencies: { selected: "npm:versioned@<2" } }),
  ]));
});
afterAll(async () => {
  await registry.close();
  rmSync(scratch, { recursive: true, force: true });
});

const run = (directory: string, args: readonly string[], expected = 0) => runBun(directory, args, { expected, env: { NPM_CONFIG_REGISTRY: registry.base } });

function project(name: string, manifest: object) {
  const directory = join(scratch, name);
  mkdirSync(directory);
  save(directory, manifest);
  return directory;
}

function save(directory: string, manifest: object) {
  writeFileSync(join(directory, "package.json"), `${JSON.stringify(manifest, null, 2)}\n`);
}

function contents(directory: string, path = "bun.lock") {
  return readFileSync(join(directory, path), "utf8");
}

function installed(directory: string, name: string) {
  return JSON.parse(contents(directory, `node_modules/${name}/package.json`)).version;
}

function lockedSelector(directory: string) {
  const lock = Bun.JSONC.parse(contents(directory));
  assert.ok(lock && typeof lock === "object" && "packages" in lock);
  const packages = lock.packages;
  assert.ok(packages && typeof packages === "object" && "selector-fits" in packages);
  assert.ok(Array.isArray(packages["selector-fits"]));
  return packages["selector-fits"][0];
}

async function selectors() {
  const dependencies = { "selector-fits": "<2.0.0", "@fixture/selected": "<2.0.0", "selector-misses": "^2.0.0" };
  const overrides = { "selector-fits@^1.0.0": "0.5.0", "@fixture/selected@^1": "0.5.0", "selector-misses@^1": "0.5.0" };
  const directory = project("selectors", { name: "root", dependencies, overrides });
  await run(directory, ["install"]);
  assert.equal(installed(directory, "selector-fits"), "0.5.0");
  assert.equal(installed(directory, "@fixture/selected"), "0.5.0");
  assert.equal(installed(directory, "selector-misses"), "2.0.0");
  const lock = contents(directory);
  const parsed = Bun.JSONC.parse(lock);
  assert.ok(parsed && typeof parsed === "object" && "overrides" in parsed, "root overrides persist");
  rmSync(join(directory, "node_modules"), { recursive: true, force: true });
  await run(directory, ["install", "--frozen-lockfile"]);
  assert.equal(installed(directory, "selector-fits"), "0.5.0");
  assert.equal(contents(directory), lock);
}

async function invalidSelectors() {
  const rows = ["^99999999999999999999", "^1 || ^99999999999999999999", "latest", "", "^2"];
  for (const [index, selector] of rows.entries()) {
    const directory = project(`invalid-${index}`, { dependencies: { "selector-fits": "<2.0.0" }, overrides: { [`selector-fits@${selector}`]: "0.5.0" } });
    await run(directory, ["install", "--lockfile-only"]);
    assert.equal(lockedSelector(directory), "selector-fits@1.0.0", selector);
    const lock = contents(directory);
    await run(directory, ["install", "--lockfile-only", "--frozen-lockfile"]);
    assert.equal(contents(directory), lock);
  }
}

async function transitive() {
  const directory = project("transitive", { dependencies: { "uses-one": "1.0.0", "uses-two": "1.0.0", "uses-latest": "1.0.0", "uses-scoped": "1.0.0" }, overrides: { versioned: "2.0.0", "@fixture/selected": "0.5.0" } });
  await run(directory, ["install"]);
  assert.equal(installed(directory, "versioned"), "2.0.0");
  assert.equal(installed(directory, "@fixture/selected"), "0.5.0");
  assert.equal(existsSync(join(directory, "node_modules/uses-one/node_modules/versioned")), false);
  const lock = contents(directory);
  await run(directory, ["install", "--frozen-lockfile"]);
  assert.equal(contents(directory), lock);
}

async function changed() {
  registry.latest.set("versioned", "1.1.0");
  const dependencies = { "uses-one": "1.0.0", "uses-latest": "1.0.0", "selector-fits": "<2.0.0" };
  const directory = project("changed", { dependencies });
  await run(directory, ["install"]);
  assert.equal(installed(directory, "versioned"), "1.1.0");
  for (const overrides of [{ versioned: "2.0.0" }, { versioned: "1.0.0" }, { "versioned@^1": "1.0.0" }, {}]) {
    const lock = contents(directory);
    const previous = installed(directory, "versioned");
    save(directory, { dependencies, overrides });
    const manifest = contents(directory, "package.json");
    const result = await run(directory, ["install", "--frozen-lockfile"], 1);
    assert.match(result.stderr, /lockfile.*frozen/);
    assert.equal(contents(directory), lock);
    assert.equal(contents(directory, "package.json"), manifest);
    assert.equal(installed(directory, "versioned"), previous);
    const production = await run(directory, ["install", "--production", "--frozen-lockfile"], 1);
    assert.match(production.stderr, /lockfile.*frozen/);
    assert.equal(contents(directory), lock);
    await run(directory, ["install"]);
    const expected = "versioned" in overrides ? overrides.versioned : "1.1.0";
    assert.equal(installed(directory, "versioned"), expected);
    if ("versioned@^1" in overrides) assert.equal(installed(directory, "uses-one/node_modules/versioned"), "1.0.0");
    const saved = contents(directory);
    await run(directory, ["install", "--frozen-lockfile"]);
    assert.equal(contents(directory), saved);
  }
}

async function unaffectedPins() {
  registry.latest.set("versioned", "1.0.0");
  const dependencies = { versioned: "latest", "uses-latest": "1.0.0", "selector-fits": "^1" };
  const directory = project("unaffected", { dependencies });
  await run(directory, ["install"]);
  registry.latest.set("versioned", "2.0.0");
  save(directory, { dependencies, overrides: { "selector-fits": "0.5.0" } });
  await run(directory, ["install"]);
  assert.equal(installed(directory, "selector-fits"), "0.5.0");
  assert.equal(installed(directory, "versioned"), "1.0.0");
  const lock = contents(directory);
  await run(directory, ["install", "--frozen-lockfile"]);
  assert.equal(contents(directory), lock);
}

async function targets() {
  registry.latest.set("versioned", "1.0.0");
  const directory = project("targets", { dependencies: { "selector-fits": "^1" }, overrides: { "selector-fits": "npm:versioned@2.0.0" } });
  await run(directory, ["install"]);
  assert.equal(installed(directory, "selector-fits"), "2.0.0");
  await run(directory, ["install", "--frozen-lockfile"]);
  const tagged = project("tag", { dependencies: { versioned: "^2" }, overrides: { versioned: "latest" } });
  await run(tagged, ["install"]);
  assert.equal(installed(tagged, "versioned"), "1.0.0");
  const lock = contents(tagged);
  registry.latest.set("versioned", "2.0.0");
  await run(tagged, ["install", "--frozen-lockfile"]);
  assert.equal(installed(tagged, "versioned"), "1.0.0");
  assert.equal(contents(tagged), lock);

  const transitiveAlias = project("transitive-alias", { dependencies: { "uses-one": "1.0.0", "uses-two": "1.0.0" }, overrides: { versioned: "npm:@fixture/selected@0.5.0" } });
  await run(transitiveAlias, ["install"]);
  assert.equal(installed(transitiveAlias, "versioned"), "0.5.0");
  assert.equal(existsSync(join(transitiveAlias, "node_modules/uses-one/node_modules/versioned")), false);
  const aliasLock = contents(transitiveAlias);
  await run(transitiveAlias, ["install", "--frozen-lockfile"]);
  assert.equal(contents(transitiveAlias), aliasLock);

  registry.latest.set("versioned", "1.0.0");
  const transitiveTag = project("transitive-tag", { dependencies: { "uses-one": "1.0.0", "uses-two": "1.0.0" }, overrides: { versioned: "latest" } });
  await run(transitiveTag, ["install"]);
  assert.equal(installed(transitiveTag, "versioned"), "1.0.0");
  const tagLock = contents(transitiveTag);
  registry.latest.set("versioned", "2.0.0");
  await run(transitiveTag, ["install", "--frozen-lockfile"]);
  assert.equal(installed(transitiveTag, "versioned"), "1.0.0");
  assert.equal(contents(transitiveTag), tagLock);
}

async function unaffectedAliasPins() {
  for (const transitive of [false, true]) {
    registry.latest.set("versioned", "1.0.0");
    const dependencies = transitive ? { "uses-alias": "1.0.0" } : { alias: "npm:versioned@latest" };
    const directory = project(`unaffected-alias-${transitive}`, { dependencies });
    await run(directory, ["install"]);
    assert.equal(installed(directory, "alias"), "1.0.0");
    registry.latest.set("versioned", "2.0.0");
    const lock = contents(directory);
    save(directory, { dependencies, overrides: { versioned: "2.0.0" } });
    const manifest = contents(directory, "package.json");
    await run(directory, ["install", "--frozen-lockfile"], 1);
    assert.equal(contents(directory), lock);
    assert.equal(contents(directory, "package.json"), manifest);
    assert.equal(installed(directory, "alias"), "1.0.0");
    await run(directory, ["install"]);
    assert.equal(installed(directory, "alias"), "1.0.0", `unrelated alias tag pin, transitive=${transitive}`);
    const saved = contents(directory);
    await run(directory, ["install", "--frozen-lockfile"]);
    assert.equal(contents(directory), saved);
  }
}

async function rootLocalTargets() {
  for (const workspace of [false, true]) {
    const directory = project(`root-local-${workspace}`, {
      ...(workspace ? { workspaces: ["parent"] } : { dependencies: { parent: "file:./parent" } }),
      overrides: { "selector-fits": "file:./replacement" },
    });
    mkdirSync(join(directory, "parent"));
    save(join(directory, "parent"), { name: "parent", version: "1.0.0", dependencies: { "selector-fits": "^1", declared: "file:./declared" } });
    mkdirSync(join(directory, "parent/declared"));
    save(join(directory, "parent/declared"), { name: "declared", version: "1.0.0" });
    mkdirSync(join(directory, "replacement"));
    save(join(directory, "replacement"), { name: "selector-fits", version: "0.5.0" });
    await run(directory, ["install"]);
    const lock = contents(directory);
    assert.match(lock, /selector-fits@(?:file|link):(?:\.\/)?replacement/);
    assert.doesNotMatch(lock, /selector-fits@(?:file|link):(?:\.\/)?parent\/replacement/);
    assert.match(lock, /declared@(?:file|link):(?:\.\/)?parent\/declared/);
    await run(directory, ["install", "--frozen-lockfile"]);
    assert.equal(contents(directory), lock);
  }
}

async function aliasSelectors() {
  const dependencies = { alias: "npm:versioned@<2", "@fixture/alias": "npm:@fixture/selected@^1", other: "npm:versioned@1.0.0", "uses-alias": "1.0.0", "uses-alias-range": "1.0.0" };
  const overrides = { "alias@npm:versioned@^1": "npm:selector-fits@0.5.0", "@fixture/alias@npm:@fixture/selected@^1": "npm:selector-fits@0.5.0", "other@npm:@fixture/selected@^1": "0.5.0", "selected@npm:versioned@^1": "npm:selector-fits@0.5.0", versioned: "2.0.0" };
  const directory = project("alias-selectors", { dependencies, overrides });
  await run(directory, ["install"]);
  assert.equal(installed(directory, "alias"), "0.5.0");
  assert.equal(installed(directory, "@fixture/alias"), "0.5.0");
  assert.equal(installed(directory, "other"), "1.0.0");
  assert.equal(installed(directory, "selected"), "0.5.0");
  const parsed = Bun.JSONC.parse(contents(directory));
  assert.ok(parsed && typeof parsed === "object" && "overrides" in parsed);
  const stored = parsed.overrides;
  assert.ok(stored && typeof stored === "object" && "alias@npm:versioned@^1" in stored && "@fixture/alias@npm:@fixture/selected@^1" in stored);
  assert.deepEqual(stored["alias@npm:versioned@^1"], { ".": "npm:selector-fits@0.5.0" });
  assert.deepEqual(stored["@fixture/alias@npm:@fixture/selected@^1"], { ".": "npm:selector-fits@0.5.0" });
  const lock = contents(directory);
  await run(directory, ["install", "--frozen-lockfile"]);
  assert.equal(contents(directory), lock);
  save(directory, { dependencies, overrides: { ...overrides, "alias@npm:versioned@^1": "npm:selector-fits@2.0.0" } });
  const manifest = contents(directory, "package.json");
  await run(directory, ["install", "--frozen-lockfile"], 1);
  assert.equal(contents(directory), lock);
  assert.equal(contents(directory, "package.json"), manifest);
  assert.equal(installed(directory, "alias"), "0.5.0");
  await run(directory, ["install"]);
  assert.equal(installed(directory, "alias"), "2.0.0");
  const changed = contents(directory);
  await run(directory, ["install", "--frozen-lockfile"]);
  assert.equal(contents(directory), changed);
}

async function invalidAliasSelectors() {
  for (const [index, selector] of ["npm:versioned@^99999999999999999999", "npm:versioned@latest", "npm:versioned@", "npm:versioned@^2"].entries()) {
    const directory = project(`invalid-alias-${index}`, { dependencies: { alias: "npm:versioned@1.0.0" }, overrides: { [`alias@${selector}`]: "npm:selector-fits@0.5.0" } });
    await run(directory, ["install"]);
    assert.equal(installed(directory, "alias"), "1.0.0", selector);
    const lock = contents(directory);
    await run(directory, ["install", "--frozen-lockfile"]);
    assert.equal(contents(directory), lock);
  }
}

test("a selector limits an override to the versions that it names", selectors);
test("an override with a selector that names no version does nothing", invalidSelectors);
test("an override holds for the dependencies of dependencies", transitive);
test("a changed override needs a new lockfile", changed);
test("an override leaves the other locked versions", unaffectedPins);
test("an override can name another package or a tag", targets);
test("an override of a package leaves an alias of it", unaffectedAliasPins);
test("a local override is relative to the root", rootLocalTargets);
test("a selector can name an alias", aliasSelectors);
test("a selector that names no version of an alias does nothing", invalidAliasSelectors);

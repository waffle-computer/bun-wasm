import { afterAll, beforeAll, test } from "bun:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { outcomeOf } from "./command.ts";
import { createRegistry, type Registry } from "./registry.ts";

const scratch = mkdtempSync(join(tmpdir(), "bun-wasm-install-basics-"));
let registry: Registry;
beforeAll(async () => { registry = await createRegistry(); });
afterAll(async () => {
  await registry.close();
  rmSync(scratch, { recursive: true, force: true });
});

interface Manifest {
  readonly name: string;
  readonly version?: string;
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly devDependencies?: Readonly<Record<string, string>>;
  readonly optionalDependencies?: Readonly<Record<string, string>>;
}

function project(name: string, manifest: Manifest = { name: "install-fixture", version: "1.0.0" }): string {
  const directory = join(scratch, name);
  mkdirSync(directory);
  writeFileSync(join(directory, "package.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  return directory;
}

enum Ends { well, failed, either }

async function bun(directory: string, args: readonly string[], ends = Ends.well, env: Readonly<Record<string, string>> = {}) {
  const outcome = await outcomeOf(directory, args, { NPM_CONFIG_REGISTRY: registry.base, ...env });
  const said = `bun ${args.join(" ")} ended with ${outcome.code}\n${outcome.output}`;
  if (ends === Ends.well) assert.equal(outcome.code, 0, said);
  if (ends === Ends.failed) assert.notEqual(outcome.code, 0, said);
  return outcome;
}

const manifest = (directory: string): Manifest => JSON.parse(readFileSync(join(directory, "package.json"), "utf8"));
const installed = (directory: string, name: string): { name: string; version: string } => JSON.parse(readFileSync(join(directory, "node_modules", name, "package.json"), "utf8"));

test("a package with a native program comes as its WebAssembly edition", async () => {
  const directory = project("wasm-distributions", { dependencies: { esbuild: "0.25.12", "uses-esbuild": "1.0.0" } });
  await bun(directory, ["install"]);
  assert.equal(installed(directory, "esbuild").name, "esbuild-wasm");
  assert.equal(installed(directory, "esbuild").version, "0.25.12");
  const result = await bun(directory, ["-e", "console.log(require('esbuild'), require('uses-esbuild'))"]);
  assert.equal(result.stdout.trim(), "esbuild-wasm@0.25.12 esbuild-wasm@0.25.12");
  const lock = readFileSync(join(directory, "bun.lock"), "utf8");
  assert.match(lock, /esbuild-wasm@0\.25\.12/);
  rmSync(join(directory, "node_modules"), { recursive: true });
  registry.setOffline(true);
  try { await bun(directory, ["install", "--frozen-lockfile"]); }
  finally { registry.setOffline(false); }
  assert.equal(installed(directory, "esbuild").name, "esbuild-wasm");
  assert.equal(readFileSync(join(directory, "bun.lock"), "utf8"), lock);
  const transitive = project("wasm-transitive", { dependencies: { "uses-esbuild": "1.0.0" } });
  await bun(transitive, ["install"]);
  assert.equal(installed(transitive, "esbuild").name, "esbuild-wasm");
  const missing = project("wasm-missing", { dependencies: { esbuild: "0.25.11" } });
  assert.match((await bun(missing, ["install"], Ends.failed)).output, /No version matching.*0\.25\.11.*esbuild-wasm/);
});

test("bun i installs, and the packages can be used and listed", async () => {
  const directory = project("aliases", { name: "install-fixture", dependencies: { "is-odd": "3.0.1" } });
  const result = await bun(directory, ["i"]);
  assert.match(result.output, /2 packages installed \[[\d.]+m?s\]/);
  assert.equal(installed(directory, "is-odd").version, "3.0.1");
  assert.equal(installed(directory, "is-number").version, "7.0.0");
  const run = await bun(directory, ["-e", "console.log(require('is-odd')(3), require('is-odd')(4))"]);
  assert.equal(run.stdout.trim(), "true false");
  const listed = await bun(directory, ["pm", "ls"]);
  assert.match(listed.output, /is-odd@3\.0\.1/);
  await bun(directory, ["install"]);
});

test("bun add and bun remove change the manifest", async () => {
  const directory = project("add");
  await bun(directory, ["add", "is-odd"]);
  assert.equal(manifest(directory).dependencies["is-odd"], "^3.0.1");
  await bun(directory, ["add", "@fixture/scoped@1.0.0", "--exact"]);
  assert.equal(manifest(directory).dependencies["@fixture/scoped"], "1.0.0");
  assert.equal(installed(directory, "@fixture/scoped").version, "1.0.0");
  await bun(directory, ["remove", "is-odd"]);
  assert.equal(manifest(directory).dependencies?.["is-odd"], undefined);
  assert.equal(existsSync(join(directory, "node_modules/is-odd")), false);
  assert.equal(installed(directory, "@fixture/scoped").version, "1.0.0");
});

test("bun add writes a development dependency with each spelling of the option", async () => {
  for (const flag of ["-d", "-D", "--dev"]) {
    const directory = project(`dev-${flag.slice(1)}`);
    await bun(directory, ["add", flag, "versioned@~1.0.0"]);
    assert.equal(manifest(directory).devDependencies?.versioned, "~1.0.0");
    assert.equal(manifest(directory).dependencies?.versioned, undefined);
    assert.equal(installed(directory, "versioned").version, "1.0.0");
  }
});

test("a second install keeps the locked versions, also without the registry", async () => {
  const directory = project("lock", { name: "install-fixture", dependencies: { versioned: "latest" } });
  registry.latest.set("versioned", "1.0.0");
  await bun(directory, ["install"]);
  const lock = readFileSync(join(directory, "bun.lock"), "utf8");
  registry.latest.set("versioned", "2.0.0");
  rmSync(join(directory, "node_modules"), { recursive: true, force: true });
  await bun(directory, ["install"]);
  assert.equal(installed(directory, "versioned").version, "1.0.0");
  assert.equal(readFileSync(join(directory, "bun.lock"), "utf8"), lock, "unchanged install rewrote lockfile");
  rmSync(join(directory, "node_modules"), { recursive: true, force: true });
  registry.setOffline(true);
  try { await bun(directory, ["install"]); } finally { registry.setOffline(false); }
  assert.equal(installed(directory, "versioned").version, "1.0.0");
});

/** What Bun 1.4.4 writes on Linux. */
const NATIVE_LOCK = `{
  "lockfileVersion": 2,
  "configVersion": 1,
  "workspaces": {
    "": {
      "name": "install-fixture",
      "dependencies": {
        "is-odd": "3.0.1",
      },
    },
  },
  "packages": {
    "is-number": ["is-number@7.0.0", "REGISTRY/tarballs/is-number-7.0.0.tgz", {}, "INTEGRITY"],

    "is-odd": ["is-odd@3.0.1", "REGISTRY/tarballs/is-odd-3.0.1.tgz", { "dependencies": { "is-number": "^7.0.0" } }, "INTEGRITY"],
  }
}
`;

test("the lockfile is the one that Bun writes elsewhere, byte for byte", async () => {
  const directory = project("lock-format", { name: "install-fixture", dependencies: { "is-odd": "3.0.1" } });
  await bun(directory, ["install"]);
  const lock = readFileSync(join(directory, "bun.lock"), "utf8").replaceAll(registry.base, "REGISTRY").replaceAll(/sha512-[\w+/=]+/g, "INTEGRITY");
  assert.equal(lock, NATIVE_LOCK);
});

test("two versions of a package, a peer and a missing optional one; no script of a package runs", async () => {
  const directory = project("dependencies", { name: "install-fixture", dependencies: { "uses-one": "1.0.0", "uses-two": "1.0.0", "peer-user": "1.0.0", "optional-user": "1.0.0", lifecycle: "1.0.0" } });
  const result = await bun(directory, ["install"]);
  const run = await bun(directory, ["-e", "console.log(require('uses-one'), require('uses-two'), require('peer-user'))"]);
  assert.equal(run.stdout.trim(), "versioned@1.1.0 versioned@2.0.0 true");
  assert.match(result.output, /Blocked 1 postinstall/);
  assert.equal(existsSync(join(directory, "node_modules/lifecycle/POSTINSTALL-RAN")), false);
  assert.equal(existsSync(join(directory, "node_modules/missing-optional")), false);
});

test("bunfig.toml can name the registry", async () => {
  const directory = project("registry-config");
  writeFileSync(join(directory, "bunfig.toml"), `[install]\nregistry = ${JSON.stringify(registry.base)}\n`);
  await bun(directory, ["add", "is-odd"], Ends.well, { NPM_CONFIG_REGISTRY: "" });
  assert.equal(installed(directory, "is-odd").version, "3.0.1");
});

test("a package with another content than announced is refused", async () => {
  const directory = project("integrity");
  const result = await bun(directory, ["add", "bad-integrity"], Ends.failed);
  assert.match(result.output, /integrity|checksum|verification/i);
  assert.equal(existsSync(join(directory, "node_modules/bad-integrity/index.js")), false);
});

test("a registry that stops answering ends the install", async () => {
  const directory = project("idle-timeout");
  const started = Date.now();
  const result = await bun(directory, ["add", "is-odd"], Ends.failed, {
    NPM_CONFIG_REGISTRY: registry.base + "/stall", BUN_CONFIG_HTTP_IDLE_TIMEOUT: "1", BUN_CONFIG_HTTP_RETRY_COUNT: "0",
  });
  assert.match(result.output, /timeout|timed out/i);
  assert.ok(Date.now() - started < 10000, "stalled registry did not honor the configured timeout");
  assert.equal(existsSync(join(directory, "node_modules/is-odd")), false);
});

test("an archive writes nothing outside its package", async () => {
  for (const name of ["path-escape", "link-escape"]) {
    const directory = project(name);
    await bun(directory, ["add", name], Ends.either);
    assert.equal(existsSync(join(scratch, "ESCAPED")), false);
    assert.equal(existsSync(join(directory, "ESCAPED")), false);
  }
});

test("bun remove keeps a package that another one needs", async () => {
  const directory = project("remove-transitive", { name: "install-fixture", dependencies: { "is-number": "7.0.0", "is-odd": "3.0.1" } });
  await bun(directory, ["install"]);
  await bun(directory, ["remove", "is-number"]);
  assert.deepEqual(manifest(directory).dependencies, { "is-odd": "3.0.1" }, "remove restored a transitive dependency to package.json");
  assert.equal(installed(directory, "is-number").version, "7.0.0");
  const result = await bun(directory, ["-e", "console.log(require('is-odd')(3))"]);
  assert.equal(result.stdout.trim(), "true");
  await bun(directory, ["install", "--frozen-lockfile"]);
  assert.deepEqual(manifest(directory).dependencies, { "is-odd": "3.0.1" });
});

test("a refused package ends the install when something needs it", async () => {
  const directory = project("required-optional-integrity", { name: "install-fixture", optionalDependencies: { "bad-integrity": "1.0.0" }, dependencies: { "z-required-integrity": "1.0.0" } });
  const result = await bun(directory, ["install"], Ends.failed);
  assert.match(result.output, /integrity|checksum|verification/i);
  assert.equal(existsSync(join(directory, "node_modules/bad-integrity/index.js")), false);
});

test("an optional peer is not installed, now or from the lockfile", async () => {
  const directory = project("optional-peer-lock", { name: "install-fixture", dependencies: { "optional-peer-user": "1.0.0" } });
  await bun(directory, ["install"]);
  assert.equal(existsSync(join(directory, "node_modules/versioned")), false);
  const lock = readFileSync(join(directory, "bun.lock"), "utf8");
  const before = registry.requests.length;
  rmSync(join(directory, "node_modules"), { recursive: true, force: true });
  await bun(directory, ["install", "--frozen-lockfile"]);
  assert.equal(existsSync(join(directory, "node_modules/versioned")), false, "locked install added an optional peer");
  assert.equal(registry.requests.slice(before).some(request => request.path === "/versioned"), false);
  assert.equal(readFileSync(join(directory, "bun.lock"), "utf8"), lock);
});

test("an optional dependency goes before a required one of the same name", async () => {
  const directory = project("optional-overrides-required", { name: "install-fixture", dependencies: { versioned: "1.0.0" }, optionalDependencies: { versioned: "2.0.0" } });
  await bun(directory, ["install"]);
  assert.equal(installed(directory, "versioned").version, "2.0.0");
  const lock = readFileSync(join(directory, "bun.lock"), "utf8");
  rmSync(join(directory, "node_modules"), { recursive: true, force: true });
  await bun(directory, ["install", "--frozen-lockfile"]);
  assert.equal(installed(directory, "versioned").version, "2.0.0");
  assert.equal(readFileSync(join(directory, "bun.lock"), "utf8"), lock);
});

test("--production leaves development dependencies out and the lockfile as it is", async () => {
  const directory = project("production-frozen", { name: "install-fixture", dependencies: { "is-odd": "3.0.1" }, devDependencies: { "@fixture/scoped": "1.0.0" } });
  await bun(directory, ["install"]);
  assert.equal(installed(directory, "@fixture/scoped").version, "1.0.0");
  const lock = readFileSync(join(directory, "bun.lock"), "utf8");
  rmSync(join(directory, "node_modules"), { recursive: true, force: true });
  await bun(directory, ["install", "--production", "--frozen-lockfile"]);
  assert.equal(installed(directory, "is-odd").version, "3.0.1");
  assert.equal(installed(directory, "is-number").version, "7.0.0");
  assert.equal(existsSync(join(directory, "node_modules/@fixture/scoped")), false);
  assert.equal(readFileSync(join(directory, "bun.lock"), "utf8"), lock, "production install rewrote the full lockfile");
});

test("two packages that need each other", async () => {
  const directory = project("tagged-cycle", { name: "install-fixture", dependencies: { "cycle-a": "latest" } });
  await bun(directory, ["install"]);
  const result = await bun(directory, ["-e", "console.log(require('cycle-a').other, require('cycle-b').other)"]);
  assert.equal(result.stdout.trim(), "cycle-b cycle-a");
  const lock = readFileSync(join(directory, "bun.lock"), "utf8");
  rmSync(join(directory, "node_modules"), { recursive: true, force: true });
  await bun(directory, ["install", "--frozen-lockfile"]);
  assert.equal(readFileSync(join(directory, "bun.lock"), "utf8"), lock);
});

test("a tag that has another version than the root", async () => {
  const directory = project("tagged-conflict-lock", { name: "install-fixture", dependencies: { versioned: "1.0.0", "uses-latest": "1.0.0" } });
  registry.latest.set("versioned", "2.0.0");
  await bun(directory, ["install"]);
  assert.equal(installed(directory, "versioned").version, "1.0.0");
  assert.equal(installed(directory, "uses-latest/node_modules/versioned").version, "2.0.0");
  const lock = readFileSync(join(directory, "bun.lock"), "utf8");
  rmSync(join(directory, "node_modules"), { recursive: true, force: true });
  await bun(directory, ["install", "--frozen-lockfile"]);
  assert.equal(installed(directory, "versioned").version, "1.0.0");
  assert.equal(installed(directory, "uses-latest/node_modules/versioned").version, "2.0.0");
  const result = await bun(directory, ["-e", "console.log(require('versioned'), require('uses-latest'))"]);
  assert.equal(result.stdout.trim(), "versioned@1.0.0 versioned@2.0.0");
  assert.equal(readFileSync(join(directory, "bun.lock"), "utf8"), lock);
});

test("--production finds a version that only a development dependency had hidden", async () => {
  const directory = project("production-frozen-conflict", { name: "install-fixture", dependencies: { "uses-one": "1.0.0" }, devDependencies: { versioned: "2.0.0" } });
  await bun(directory, ["install"]);
  assert.equal(installed(directory, "versioned").version, "2.0.0");
  const lock = readFileSync(join(directory, "bun.lock"), "utf8");
  rmSync(join(directory, "node_modules"), { recursive: true, force: true });
  await bun(directory, ["install", "--production", "--frozen-lockfile"]);
  const result = await bun(directory, ["-e", "console.log(require('uses-one'))"]);
  assert.equal(result.stdout.trim(), "versioned@1.1.0");
  assert.equal(readFileSync(join(directory, "bun.lock"), "utf8"), lock);
});

test("a locked package that moves is not resolved again", async () => {
  const directory = project("rehoisted-tagged-parent", { name: "install-fixture", dependencies: { "rehoist-parent": "1.0.0", "uses-rehoist-parent": "1.0.0" } });
  registry.latest.set("rehoist-child", "1.0.0");
  await bun(directory, ["install"]);
  assert.equal(installed(directory, "rehoist-parent").version, "1.0.0");
  assert.equal(installed(directory, "uses-rehoist-parent/node_modules/rehoist-parent").version, "2.0.0");
  assert.equal(installed(directory, "rehoist-child").version, "1.0.0");
  registry.latest.set("rehoist-child", "2.0.0");
  // Clear cached metadata so a mistaken resolution cannot silently use the old dist tag.
  rmSync(join(directory, "cache"), { recursive: true, force: true });
  const before = registry.requests.length;
  await bun(directory, ["remove", "rehoist-parent"]);
  const metadata = registry.requests.slice(before).filter(request => !request.path.startsWith("/tarballs/"));
  assert.deepEqual(metadata, [], "moving a locked package fetched new registry metadata");
  assert.deepEqual(manifest(directory).dependencies, { "uses-rehoist-parent": "1.0.0" });
  assert.equal(installed(directory, "rehoist-parent").version, "2.0.0");
  assert.equal(installed(directory, "rehoist-child").version, "1.0.0");
  const result = await bun(directory, ["-e", "console.log(require('rehoist-parent'), require('uses-rehoist-parent'))"]);
  assert.equal(result.stdout.trim(), "rehoist-child@1.0.0 rehoist-child@1.0.0");
  assert.doesNotMatch(readFileSync(join(directory, "bun.lock"), "utf8"), /rehoist-child@2\.0\.0/);
});

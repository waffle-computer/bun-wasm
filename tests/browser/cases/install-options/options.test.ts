import { afterAll, beforeAll, test } from "bun:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { runBun } from "./command.ts";
import { createRegistry, type Registry } from "./registry.ts";

const scratch = mkdtempSync(join(tmpdir(), "bun-wasm-package-options-"));
let registry: Registry;
beforeAll(async () => { registry = await createRegistry(); });
afterAll(async () => {
  await registry.close();
  rmSync(scratch, { recursive: true, force: true });
});

const run = (directory: string, args: readonly string[], expected = 0, env: Readonly<Record<string, string>> = {}) =>
  runBun(directory, args, { expected, env: { NPM_CONFIG_REGISTRY: registry.base, ...env } });

function project(name: string, manifest: object) {
  const directory = join(scratch, name);
  mkdirSync(directory);
  writeFileSync(join(directory, "package.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  return directory;
}

function contents(directory: string, name = "package.json") {
  return readFileSync(join(directory, name), "utf8");
}

async function lockOnly() {
  registry.latest.set("versioned", "1.1.0");
  const directory = project("lock-only", { name: "root", dependencies: { versioned: ">=1 1", "uses-one": "1.0.0" }, overrides: { "versioned@^99999999999999999999": "2.0.0" } });
  const before = contents(directory);
  const start = registry.requests.length;
  await run(directory, ["install", "--lockfile-only"]);
  assert.equal(contents(directory), before);
  assert.equal(existsSync(join(directory, "node_modules")), false);
  assert.ok(registry.requests.length > start, "lock-only resolves registry metadata");
  assert.ok(registry.requests.slice(start).every(request => !request.path.startsWith("/tarballs/")), "lock-only must not fetch payloads");
  const lock = contents(directory, "bun.lock");
  assert.match(lock, /versioned@1\.1\.0/);
  mkdirSync(join(directory, "node_modules"));
  writeFileSync(join(directory, "node_modules", "sentinel"), "preserve");
  await run(directory, ["install", "--lockfile-only", "--frozen-lockfile"]);
  assert.equal(contents(directory, "bun.lock"), lock);
  assert.equal(contents(directory, "node_modules/sentinel"), "preserve");
  writeFileSync(join(directory, "package.json"), JSON.stringify({ dependencies: { versioned: "2.0.0" } }));
  const changed = contents(directory);
  const result = await run(directory, ["install", "--lockfile-only", "--frozen-lockfile"], 1);
  assert.match(result.stderr, /lockfile.*frozen/);
  assert.equal(contents(directory, "bun.lock"), lock);
  assert.equal(contents(directory), changed);
  assert.equal(contents(directory, "node_modules/sentinel"), "preserve");
  writeFileSync(join(directory, "package.json"), before);
  await run(directory, ["install", "--frozen-lockfile"]);
  assert.equal(JSON.parse(contents(directory, "node_modules/versioned/package.json")).version, "1.1.0");
  assert.equal(contents(directory, "bun.lock"), lock);
}

async function missingVersion() {
  const directory = project("missing-version", { dependencies: { versioned: "^99999999999999999999" } });
  const before = contents(directory);
  const start = registry.requests.length;
  const result = await run(directory, ["install"], 1);
  assert.ok(result.stderr.includes('error: No version matching "^99999999999999999999" found for specifier "versioned" (but package exists)'));
  assert.deepEqual(registry.requests.slice(start).map(request => request.path), ["/versioned"]);
  assert.equal(contents(directory), before);
  assert.equal(existsSync(join(directory, "bun.lock")), false);
  assert.equal(existsSync(join(directory, "node_modules")), false);
}

async function invalidVersion() {
  const rows = [
    { version: "1.0.18446744073709551616", arg: "patch", stderr: 'error: Current version "1.0.18446744073709551616" is not a valid semver\n' },
    { version: "1.0.0", arg: "1.0.18446744073709551616", stderr: 'error: Invalid version argument: "1.0.18446744073709551616"\nnote: Valid options: patch, minor, major, prepatch, preminor, premajor, prerelease, from-git, or a specific semver version\n' },
  ];
  for (const invalid of ["9007199254740992.0.0", "1.2"]) {
    rows.push({ version: invalid, arg: "patch", stderr: `error: Current version "${invalid}" is not a valid semver\n` });
    rows.push({ version: "1.0.0", arg: invalid, stderr: `error: Invalid version argument: "${invalid}"\nnote: Valid options: patch, minor, major, prepatch, preminor, premajor, prerelease, from-git, or a specific semver version\n` });
  }
  for (const [index, row] of rows.entries()) {
    const directory = project(`invalid-version-${index}`, { name: "root", version: row.version });
    const before = contents(directory);
    const result = await run(directory, ["pm", "version", row.arg, "--no-git-tag-version"], 1);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, row.stderr);
    assert.equal(contents(directory), before);
    assert.equal(existsSync(join(directory, "bun.lock")), false);
  }
}

async function validVersion() {
  const directory = project("valid-version", { name: "root", version: "1.2.3" });
  const rows: [string, string][] = [["patch", "1.2.4"], ["minor", "1.3.0"], ["major", "2.0.0"], ["v3.4.5-rc.1+build", "3.4.5-rc.1"], ["patch", "3.4.5"]];
  for (const [arg, expected] of rows) {
    const result = await run(directory, ["pm", "version", arg, "--no-git-tag-version"]);
    assert.equal(result.stdout, `v${expected}\n`);
    assert.equal(JSON.parse(contents(directory)).version, expected);
  }
  const before = contents(directory);
  const dry = await run(directory, ["pm", "version", "minor", "--no-git-tag-version", "--dry-run"]);
  assert.equal(dry.stdout, "v3.5.0\n");
  assert.equal(contents(directory), before);
  const same = await run(directory, ["pm", "version", "3.4.5", "--no-git-tag-version"], 1);
  assert.equal(same.stderr, "error: Version not changed\n");
  assert.equal(contents(directory), before);
  assert.equal(existsSync(join(directory, "bun.lock")), false);
  assert.equal(existsSync(join(directory, "node_modules")), false);
}

const PROBE = `
  const result = { node: Bun.which("node"), output: "" };
  try { result.output = new TextDecoder().decode(Bun.spawnSync(["node", "-e", "console.log('path-child')"]).stdout).trim(); } catch {}
  console.log(JSON.stringify(result));
`;

/** A script starts `node` even where the caller's PATH has none: Bun puts itself there under that name. */
async function scriptPath() {
  const directory = project("script-path", { scripts: { probe: "bun probe.ts", explicit: `${JSON.stringify(process.execPath)} probe.ts` } });
  writeFileSync(join(directory, "probe.ts"), PROBE);
  const own = dirname(process.execPath);
  for (const entry of ["probe.ts", "probe", "explicit"]) for (const path of [own, `/restricted:${own}`]) {
    const { stdout } = await run(directory, ["run", entry], 0, { PATH: path });
    const found = JSON.parse(stdout) as { node: string | null; output: string };
    assert.ok(found.node, `${entry} with PATH=${path}: ${stdout}`);
    assert.equal(found.output, "path-child", `${entry} with PATH=${path}`);
  }
}

test("--lockfile-only writes the lockfile and nothing else", lockOnly);
test("a version that nobody published is named, and nothing is written", missingVersion);
test("bun pm version refuses what isn't a version", invalidVersion);
test("bun pm version raises or sets the version", validVersion);
test("a package script finds node with any PATH that has Bun", scriptPath);

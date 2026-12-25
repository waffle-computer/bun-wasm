import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { expandedCiWorkflow } from "./fixtures/ci-jsc-workflow";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { automaticChecks, checkArguments, checkBatches, checkCommand, discoverChecks, namedCheckBatches, parseCheck, runCheck, selectCheckBatch, selectChecks, shardTestFiles, testJobs, waitingChecks } from "./test-checks";

// Tests here start real processes or browsers. The limit only catches a hang.
setDefaultTimeout(120_000);

const root = resolve(import.meta.dir, "..");

test("named batches retain their allowed owners and reject malformed names", () => {
  const path = "scripts/example.test.ts";
  for (const owner of ["web", "web-browser", "native-probe", "runtime"]) {
    expect(parseCheck({ owner, path, batch: "10-interface", ...(owner === "native-probe" ? { inputs: [path] } : {}) }, `${owner}-example.json`).batch).toBe("10-interface");
  }
  for (const owner of ["quality", "package-extra", "cmake"]) {
    expect(() => parseCheck({ owner, path, batch: "10-interface" }, `${owner}-example.json`)).toThrow("Invalid check batch");
  }
  for (const batch of [null, 1, [], {}, "", "interface", "10-", "10-Interface"]) {
    expect(() => parseCheck({ owner: "web-browser", path, batch }, "web-browser-example.json")).toThrow("Invalid check batch");
  }
});

const scratch: string[] = [];
afterEach(() => { for (const path of scratch.splice(0)) rmSync(path, { recursive: true, force: true }); });

function fixture() {
  const path = mkdtempSync(join(tmpdir(), "bun-wasm-check-discovery-"));
  scratch.push(path);
  mkdirSync(join(path, "checks"));
  mkdirSync(join(path, "scripts"));
  writeFileSync(join(path, "scripts/example.test.ts"), "");
  writeFileSync(join(path, "checks/runtime-example.json"), JSON.stringify({ owner: "runtime", path: "scripts/example.test.ts", localRuntime: true }));
  return path;
}

function manifest(directory: string, fields: unknown, filename = "runtime-example.json") {
  writeFileSync(join(directory, "checks", filename), JSON.stringify(fields));
}

test("a waiting check says why, runs with no owner, and is counted", () => {
  const path = "scripts/example.test.ts";
  const reason = "It needs a driver in a page.";
  for (const waiting of ["", " ", true, null]) expect(() => parseCheck({ owner: "runtime", path, waiting }, "runtime-example.json")).toThrow("says why");
  const checks = [parseCheck({ owner: "runtime", path, localRuntime: true, waiting: reason }, "runtime-example.json"),
    parseCheck({ owner: "runtime", path: "scripts/other.test.ts", localRuntime: true }, "runtime-other.json")];
  expect(selectChecks("runtime", checks)).toEqual(["scripts/other.test.ts"]);
  expect(selectChecks("local-runtime", checks)).toEqual(["scripts/other.test.ts"]);
  expect(waitingChecks("runtime", checks)).toEqual([{ path, reason }]);
  const printed = spawnSync("bun", ["./test-checks.ts", "waiting"], { cwd: import.meta.dir, encoding: "utf8" });
  expect(printed.status, printed.stderr).toBe(0);
  for (const owner of ["runtime", "native-probe"]) {
    const waiting = waitingChecks(owner);
    expect(waiting.length).toBeGreaterThan(0);
    expect(printed.stdout).toContain(`${waiting.length} checks of ${owner} wait and don't run:`);
  }
});

test("CI runs every owner whose checks don't all wait", () => {
  const workflow = expandedCiWorkflow();
  const web = readFileSync(join(root, "scripts/test-web-host.sh"), "utf8");
  for (const owner of ["runtime", "package-extra", "cmake", "web-browser"]) expect(workflow.match(new RegExp(`bun scripts/test-checks\\.ts ${owner}\\n`, "g"))).toHaveLength(1);
  expect(workflow).toContain("bun run quality --javascript");
  expect(workflow).toContain("bun scripts/test-checks.ts native-probe");
  expect(web.match(/bun scripts\/test-checks\.ts web\n/g)).toHaveLength(1);
});

test("testJobs validates bounds and shardTestFiles distributes every path once and spreads heavy files for relative and absolute paths", () => {
  expect(testJobs(undefined)).toBe(1);
  for (const value of ["1", "2", "3", "4"]) expect(testJobs(value)).toBe(Number(value));
  for (const value of ["", "0", "5", "2.5", "-1", "abc"]) expect(() => testJobs(value)).toThrow("Invalid BUN_WASM_TEST_JOBS");
  const files = selectChecks("quality");
  const relativeShards = shardTestFiles(files, 4);
  const absoluteFiles = files.map(path => join(root, path));
  const absoluteShards = shardTestFiles(absoluteFiles, 4);
  for (const [shards, expected] of [[relativeShards, files], [absoluteShards, absoluteFiles]] as const) {
    expect(shards).toHaveLength(4);
    expect(shards.flat().toSorted()).toEqual(expected.toSorted());
    expect(new Set(shards.flat()).size).toBe(expected.length);
  }
  const heavyPrefix = ["scripts/ci-changes.test.ts", "scripts/quality-probes.test.ts", "scripts/spidermonkey-filenames.test.ts", "scripts/update-waffle-records.test.ts"];
  for (const [index, file] of heavyPrefix.entries()) {
    expect(relativeShards[index]?.[0]).toBe(file);
    expect(absoluteShards[index]?.[0]).toBe(join(root, file));
  }
});

test("runShardedFiles preserves sibling and signaled child diagnostics instead of discarding buffered output", () => {
  const directory = fixture();
  writeFileSync(join(directory, "ok.test.ts"), 'import { test } from "bun:test"; test("ok", () => { console.log("SIBLING_DIAGNOSTIC_OK"); });\n');
  writeFileSync(join(directory, "killed.test.ts"), 'import { test } from "bun:test"; test("killed", () => { console.log("SIGNALED_DIAGNOSTIC_BEFORE_KILL"); process.kill(process.pid, "SIGTERM"); });\n');
  const script = `import { runShardedFiles } from ${JSON.stringify(join(root, "scripts/test-checks.ts"))};
process.exitCode = await runShardedFiles([${JSON.stringify(join(directory, "ok.test.ts"))}, ${JSON.stringify(join(directory, "killed.test.ts"))}], 2);
`;
  const result = spawnSync(process.execPath, ["-e", script], { encoding: "utf8", timeout: 30_000 });
  expect(result.status).not.toBe(0);
  expect(result.stdout).toContain("SIBLING_DIAGNOSTIC_OK");
  expect(result.stdout).toContain("SIGNALED_DIAGNOSTIC_BEFORE_KILL");
  expect(result.stdout).toContain("terminated by SIGTERM");
});

test("runtime declarations retain process isolation and source selection inputs together", () => {
  const raw = { owner: "runtime", path: "scripts/example.test.ts", isolation: "process", inputs: ["scripts/example.ts"] };
  const parsed = parseCheck(raw, "runtime-example.json");
  expect(parsed).toEqual({ owner: "runtime", path: raw.path, isolation: "process", inputs: raw.inputs, batch: "default", localRuntime: false });
  expect(raw).toEqual({ owner: "runtime", path: "scripts/example.test.ts", isolation: "process", inputs: ["scripts/example.ts"] });
  expect(parseCheck({ owner: "runtime", path: raw.path, isolation: "process" }, "runtime-example.json")).toEqual({
    owner: "runtime", path: raw.path, isolation: "process", inputs: [], batch: "default", localRuntime: false,
  });
});

test("discovery is sorted and adding a feature needs no shared command edit", () => {
  const directory = fixture();
  writeFileSync(join(directory, "scripts/another.test.ts"), "");
  manifest(directory, { owner: "runtime", path: "scripts/another.test.ts", localRuntime: true }, "runtime-another.json");
  expect(selectChecks("runtime", discoverChecks(directory))).toEqual(["scripts/another.test.ts", "scripts/example.test.ts"]);
  expect(() => selectChecks("web", discoverChecks(directory))).toThrow("Missing checks");
});

test("a later hostname feature keeps the formats limit under its existing single owner", () => {
  const directory = fixture();
  for (const path of ["formats-input-limit", "hostname-normalization"]) {
    writeFileSync(join(directory, `scripts/${path}.test.ts`), "");
    manifest(directory, { owner: "runtime", path: `scripts/${path}.test.ts`, localRuntime: true }, `runtime-${path}.json`);
  }
  expect(selectChecks("runtime", discoverChecks(directory))).toEqual(["scripts/example.test.ts", "scripts/formats-input-limit.test.ts", "scripts/hostname-normalization.test.ts"]);
  expect(discoverChecks().filter(check => check.path === "scripts/formats-input-limit.test.ts")).toEqual([
    { owner: "runtime", path: "scripts/formats-input-limit.test.ts", localRuntime: true, batch: "default", inputs: [] },
  ]);
});

test.each([
  { owner: "runtime", path: "scripts/../outside.test.ts" },
  { owner: "runtime", path: "/tmp/outside.test.ts" },
  { owner: "runtime", path: "scripts/example.test.ts;exit 0" },
  { owner: "runtime", path: "scripts/*.test.ts" },
  { owner: "runtime", path: "web/tests/example.test.ts" },
  { owner: "runtime", path: "scripts/example.test.ts", command: "true" },
  { owner: "unknown", path: "scripts/example.test.ts" },
  { owner: "runtime", path: "scripts/example.test.ts", localRuntime: "true" },
  { path: "scripts/example.test.ts" },
  { owner: "quality", path: "scripts/example.test.ts", batch: "10-web" },
])("unsafe or malformed manifest is rejected: %j", fields => {
  const directory = fixture();
  manifest(directory, fields);
  expect(() => discoverChecks(directory)).toThrow();
});

test("missing, duplicate and linked inputs fail closed", () => {
  const directory = fixture();
  manifest(directory, { owner: "web", path: "scripts/example.test.ts" }, "web-duplicate.json");
  expect(() => discoverChecks(directory)).toThrow("Duplicate check owner");
  rmSync(join(directory, "checks/web-duplicate.json"));
  rmSync(join(directory, "scripts/example.test.ts"));
  expect(() => discoverChecks(directory)).toThrow();
  symlinkSync(join(root, "scripts/test-checks.test.ts"), join(directory, "scripts/example.test.ts"));
  expect(() => discoverChecks(directory)).toThrow("Unsafe linked check");
});

test.each([[], ["../outside.ts"], ["/outside.ts"], ["web/src/*.ts"], ["web/src/../outside.ts"], ["web/src/"], ["web/src/file.ts", "web/src/file.ts"], [17], "web/src/file.ts", null].map(inputs => ({ inputs })))("producer consumers reject unsafe secondary inputs $inputs", ({ inputs }) => {
  for (const owner of ["native-probe", "runtime"]) expect(() => parseCheck({ owner, path: "scripts/example.test.ts", inputs }, `${owner}-example.json`)).toThrow();
});

test("runtime helpers preserve one blocking owner and local preflight selection", () => {
  const path = "scripts/example.test.ts";
  const inputs = ["web/scripts/run.ts", "tests/fixtures/net-fetch/expected.txt"];
  const check = parseCheck({ owner: "runtime", path, localRuntime: true, inputs }, "runtime-example.json");
  expect(check).toMatchObject({ owner: "runtime", path, inputs });
  expect(selectChecks("runtime", [check])).toEqual([path]);
  expect(selectChecks("local-runtime", [check])).toEqual([path]);
  expect(() => selectChecks("web", [check])).toThrow("Missing checks for web");
});

test("runner uses argv and failure propagation, not a shell command string", () => {
  expect(checkCommand(["scripts/example.test.ts"])).toEqual(["bun", "test", join(root, "scripts/example.test.ts")]);
  const result = spawnSync("bun", ["./test-checks.ts", "invalid-owner"], { cwd: import.meta.dir, encoding: "utf8" });
  expect(result.status).not.toBe(0);
  expect(result.stderr).toContain("Unknown check owner");
  expect(runCheck(["bun", "-e", "process.exit(23)"])).toBe(23);
});

function testFiles(folder: string): string[] {
  return readdirSync(join(root, folder), { withFileTypes: true }).flatMap(entry => {
    const path = `${folder}/${entry.name}`;
    return entry.isDirectory() ? testFiles(path) : /\.test\.[cm]?[jt]s$/.test(entry.name) ? [path] : [];
  });
}

test("every script test has one owner", () => {
  const owned = discoverChecks().map(check => check.path).concat(automaticChecks().map(check => check.path));
  expect(new Set(owned).size).toBe(owned.length);
  expect(testFiles("scripts").filter(path => !owned.includes(path))).toEqual([]);
});

test("a run can name one batch of an owner", () => {
  const batches = namedCheckBatches("web");
  expect(batches.flatMap(batch => batch.paths).toSorted()).toEqual(selectChecks("web"));
  expect(checkBatches("web")).toEqual(batches.map(batch => batch.paths));
  expect(checkBatches("local-runtime")).toEqual([selectChecks("local-runtime")]);
  const [first] = batches;
  expect(selectCheckBatch("web", first!.name)).toEqual(first!.paths);
  expect(() => selectCheckBatch("web", "missing")).toThrow("Unknown check batch");
  expect(checkArguments(["web", "--batch", "10-web", "--list"])).toEqual({ owner: "web", batch: "10-web", list: true, batches: false });
  for (const args of [["--batch"], ["--batch", "--list"], ["--batch", "10-web", "--batches"], ["--batches", "--list"], ["--profile", "split"]]) {
    expect(() => checkArguments(["web"].concat(args))).toThrow();
  }
});

test("dormant Hermes proof controls stay outside explicit and automatic CI discovery", () => {
  const path = "tests/hermes/promise-ownership.test.ts";
  expect(testFiles("tests/hermes")).toContain(path);
  const paths = discoverChecks().map(check => check.path).concat(automaticChecks().map(check => check.path));
  expect(paths.filter(path => /^scripts\/hermes-|^tests\/hermes\//.test(path))).toEqual([]);
  const route = readFileSync(join(root, "tests/hermes/run.sh"), "utf8");
  const command = "bun test ./tests/hermes/promise-ownership.test.ts";
  expect(route.split(command)).toHaveLength(2);
  expect(route.indexOf(command)).toBeLessThan(route.indexOf('expect eval "2"'));
  expect(route).toContain("set -euo pipefail");
});

test("selected tests cannot import hidden test barrels that give a fixture a second owner", () => {
  const paths = discoverChecks().map(check => check.path).concat(automaticChecks().map(check => check.path));
  for (const path of paths) expect(readFileSync(join(root, path), "utf8")).not.toMatch(/^import\s+(?:.*from\s+)?["'][^"']+\.test\.[cm]?[jt]s["']/m);
}, 30_000);

test("native-probe inputs are typed and the source utility retains its lightweight owner", () => {
  const checks = discoverChecks();
  expect(selectChecks("cmake", checks)).toContain("scripts/tls-probe.test.ts");
  expect(selectChecks("native-probe", checks)).toEqual(["scripts/quickjs-regexp-test.test.ts", "scripts/tls-probe-live.test.ts"]);
  const directory = fixture();
  writeFileSync(join(directory, "scripts/probe.test.ts"), "");
  const invalid = [undefined, [], ["../secret"], ["source.ts", "source.ts"], "source.ts"];
  for (const inputs of invalid) {
    manifest(directory, { owner: "native-probe", path: "scripts/probe.test.ts", inputs }, "native-probe-fixture.json");
    expect(() => discoverChecks(directory)).toThrow("native-probe");
  }
});

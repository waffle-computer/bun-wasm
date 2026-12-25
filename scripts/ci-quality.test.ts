import { expandedCiWorkflow } from "./fixtures/ci-jsc-workflow";
import { expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { discoverChecks, automaticChecks, checkId, nativeGroups, selectChecks } from "./test-checks";
import { proveCheckMigration } from "./migrations/discover-checks";
import { qualityGates } from "./quality";
import { rustTestPackages } from "./rust-test-packages";
import { inBatches, missingPackages, parseArchives, planArchives, prefetchArchive } from "../web/scripts/ci-browser-deps";

// Tests here start real processes or browsers. The limit only catches a hang.
setDefaultTimeout(120_000);

const workflow = expandedCiWorkflow();
const boatShell = "setpriv --inh-caps=-all --ambient-caps=-all bash --noprofile --norc -e -o pipefail {0}";
const quality = workflowJob("quality");
const checkpoint = workflowJob("native-quality");
const producer = workflowJob("guests");
const runtime = workflowJob("runtime");
const rust = checkpoint + producer + runtime;

function workflowJob(name: string): string {
  const job = workflow.split(`\n  ${name}:\n`)[1]?.split(/\n  [\w-]+:\n/, 1)[0];
  if (!job) throw new Error(`Missing job ${name}`);
  return job;
}

test("CI shares one exact Node patch across TLS handoff jobs and preserves direct spread eval scope", () => {
  const pin = workflowField(workflowField(Bun.YAML.parse(workflow), "env"), "CI_NODE_VERSION");
  expect(pin).toMatch(/^26\.\d+\.\d+$/);
  const versions = Array.from(workflow.matchAll(/^\s+node-version: (.+)$/gm), match => match[1]);
  expect(versions.length).toBeGreaterThan(0);
  expect(versions.every(version => version === "${{ env.CI_NODE_VERSION }}")).toBe(true);
  for (const job of [checkpoint, producer]) expect(job).toContain("node-version: ${{ env.CI_NODE_VERSION }}");
  const reference = spawnSync("node", ["-e", 'process.stdout.write(String(Function("values", "storage", "return eval(...values)")(["storage"], 17)))'], { encoding: "utf8" });
  expect(reference.status, reference.stderr).toBe(0);
  expect(reference.stdout).toBe("17");
});

test("JavaScript quality prepares only preinstalled tiny controls without toolchain installation or heavy builds", () => {
  const job = workflowField(workflowField(Bun.YAML.parse(workflow), "jobs"), "quality");
  expect(workflowField(job, "timeout-minutes")).toBe(15);
  const preparation = nativeWorkflowStep("name", "Prepare preinstalled native control compilers", "quality");
  expect(workflowField(preparation, "run")).toBe("bun scripts/ci-native-control-compilers.ts");
  expect(workflowField(preparation, "env")).toEqual({ TMPDIR: "${{ runner.temp }}" });
  expect(preparation).not.toHaveProperty("if");
  expect(preparation).not.toHaveProperty("continue-on-error");
  expect(preparation).not.toHaveProperty("timeout-minutes");
  expect(quality).not.toMatch(/RUSTUP_HOME|CARGO_HOME|CARGO_TARGET_DIR/);
  expect(selectChecks("quality").filter(path => path === "scripts/ci-native-control-compilers.test.ts")).toHaveLength(1);
  expect(quality).toMatch(/run: bun scripts\/ci-native-control-compilers\.ts\n      - name: Blocking quality gates/);
  expect(quality).not.toMatch(/rustup\s+(?:toolchain|target|component)\s+(?:install|add|update)|rustup\s+update|cargo\s+(?:build|test|check)|build-(?:bun|jsc|spidermonkey)|native-library|core-producer|side-producer/);
  const preparationSource = readFileSync(new URL("./ci-native-control-compilers.ts", import.meta.url), "utf8");
  expect(preparationSource).not.toMatch(/\b(?:cargo|curl|wget)\b|"(?:install|update|download)"|cache\/(?:restore|save)/);
  expect(quality).toContain("bun run quality --javascript");
  expect(quality).not.toContain("rust-toolchain");
  expect(quality).not.toContain("sync-bun.sh");
});

test("Web parser probe uses the pinned compiler and restored toolchain before its unit gate", () => {
  const web = (workflow.split("\n  web-unit:\n")[1] ?? "").split(/\n  \S/)[0] ?? "";
  const channel = readFileSync(new URL("../rust-toolchain.toml", import.meta.url), "utf8").match(/^channel\s*=\s*"([^"]+)"/m)?.[1];
  if (!channel) throw new Error("Missing pinned compiler");
  const unit = web.indexOf("- name: Web host unit, CLI shim, type and bundle gates");
  const setup = web.indexOf("- name: Configure Web compiler toolchain");
  const restore = web.indexOf("id: web-rustup-cache");
  const install = web.indexOf("uses: dtolnay/rust-toolchain@nightly");
  expect(setup).toBeGreaterThan(0);
  expect(restore).toBeGreaterThan(setup);
  expect(install).toBeGreaterThan(restore);
  expect(unit).toBeGreaterThan(install);
  expect(web).toContain(`RUSTUP_TOOLCHAIN=${channel}`);
  expect(web).toContain(`toolchain: ${channel}`);
  expect(web).toContain("rust-toolchain-v2-${{ runner.os }}-${{ runner.arch }}-${{ hashFiles('rust-toolchain.toml') }}");
  expect(web).toContain('CARGO_HOME=$RUNNER_TEMP/cargo');
  expect(web).toContain('RUSTUP_HOME=$RUNNER_TEMP/rustup');
  expect(web).toContain("components: rust-src, rustfmt, clippy");
  expect(web).toContain("targets: wasm32-wasip1, wasm32-wasip1-threads, wasm32-unknown-unknown");
  expect(web).not.toContain("Witness the image Rust toolchain");
});

test("native checks share one cached target through the quality checkpoint", () => {
  expect(rust).toContain("needs.selection.outputs.programs == 'true'");
  expect(rust).toContain("CARGO_TARGET_DIR=$GITHUB_WORKSPACE/target");
  expect(rust).toContain("${{ env.CARGO_TARGET_DIR }}");
  expect(rust).toContain("${{ env.CARGO_HOME }}/registry");
  expect(rust).toContain("restore-keys: |\n            native-v");
  expect(rust).not.toContain("Swatinem/rust-cache");
  expect(rust).toContain("bun scripts/quality-rust.ts --checks-only");
  expect(rust.match(/cargo test /g)).toHaveLength(1);
  expect(rust).toContain("--lib modules::tests::host_");
});

test("native job budgets and names match the consolidated blocking graph", () => {
  const jobs = workflowField(Bun.YAML.parse(workflow), "jobs");
  if (typeof jobs !== "object" || jobs === null) throw new Error("Missing workflow jobs");
  const budgets = Object.fromEntries(Object.entries(jobs).map(([id, job]) => [id, workflowField(job, "timeout-minutes")]));
  expect(budgets).toEqual({
    selection: 5, quality: 15, "web-unit": 10, "web-browser": 15,
    "native-quality": 35, guests: 90, runtime: 30, fixtures: 60,
    "ci-result": 5, "update-status": 5,
  });
  const names = Object.fromEntries(Object.entries(jobs).map(([id, job]) => [id, workflowField(job, "name")]));
  expect(names).toEqual({
    selection: "CI selection", quality: "Source quality",
    "web-unit": "Web host unit and types", "web-browser": "Web browser",
    "native-quality": "Native quality checkpoint", guests: "Bun's programs",
    runtime: "Runtime", fixtures: "Programs in a page (${{ matrix.browser }})",
    "ci-result": "Code quality", "update-status": "Report automated update statuses",
  });
  expect(rust).not.toContain("Whole-job guard");
});

test("owned Rust formatting blocks before native setup and has no late duplicate", () => {
  const format = checkpoint.indexOf("bun scripts/quality-rust.ts --format-only");
  expect(format).toBeGreaterThan(checkpoint.indexOf("Save completed rustup-cache setup"));
  expect(format).toBeLessThan(checkpoint.indexOf("Install native build tools"));
  expect(rust.match(/quality-rust\.ts --format-only/g)).toHaveLength(1);
  expect(rust.match(/quality-rust\.ts --checks-only/g)).toHaveLength(1);
  expect(rust).not.toContain("bun run quality --native");
  expect(rust).toContain("bun run quality:wasi");
});

test("native fixture groups cover every fixture once across parallel runs", () => {
  const paths = selectChecks("native");
  for (const count of [1, 2, 4, 1000]) {
    const groups = nativeGroups(paths, count);
    expect(groups).toHaveLength(Math.min(count, paths.length));
    expect(groups.every(group => group.length > 0)).toBe(true);
    expect(groups.flat().toSorted()).toEqual(paths.toSorted());
  }
});

const originalCmakeOwners = ["scripts/cmake-cache.test.ts", "scripts/jsc-memory-telemetry.test.ts"];

function expectOriginalCmakeOwners(paths: readonly string[]): void {
  expect(paths.filter(path => originalCmakeOwners.includes(path))).toEqual(originalCmakeOwners);
}

test("CMake owner migration accepts new features and rejects missing original owners", () => {
  expectOriginalCmakeOwners(originalCmakeOwners.concat(["scripts/future-feature.test.ts"]));
  expect(() => expectOriginalCmakeOwners(originalCmakeOwners.slice(1))).toThrow();
});

test("every migrated selection retains one blocking owner and the original local runtime set", () => {
  expect(proveCheckMigration().deduplicated).toHaveLength(7);
  expectOriginalCmakeOwners(selectChecks("cmake"));
  // By check id: two commands of one shared-group fixture share a path and are two executions.
  const checks = discoverChecks().map(checkId).concat(automaticChecks().map(check => check.path));
  expect(new Set(checks).size).toBe(checks.length);
  expect(selectChecks("quality")).toContain("scripts/runtime-ts-small.test.ts");
  expect(selectChecks("web")).toContain("scripts/runtime-sqlite.test.ts");
  expect(selectChecks("runtime")).not.toContain("scripts/runtime-emission.test.ts");
  expect(workflow.match(/run: bash \.\.\/scripts\/test-web-host\.sh --unit/g)).toHaveLength(1);
  expect(quality.match(/run: bun run quality --javascript/g)).toHaveLength(1);
});

test("Rust tests are compiled and run once, with Clippy covering test targets and TLS recording verified against crypto-sys", () => {
  const script = readFileSync(new URL("./quality-rust.ts", import.meta.url), "utf8");
  expect(script.match(/await runCargoVerified\(/g)).toHaveLength(1);
  expect(script).toContain('"--all-targets", "--release", "--no-deps"');
  expect(script).toContain('["cargo", "test", "--locked", "--release"].concat(rustTestPackages(metadata)');
  expect(script).toContain('["cargo", "test", "--locked", "--release", "-p", "bunwasm-crypto-sys", "-j", jobs]');
  expect(script).toContain('["metadata", "--locked", "--no-deps", "--format-version", "1"]');
});

test("Rust tests select every workspace member and the patched crates without --workspace", () => {
  const metadata = {
    packages: [
      { id: "path+file:///repo/crates/bunwasm-runtime#0.0.53", name: "bunwasm-runtime" },
      { id: "path+file:///repo/crates/bunwasm-cli#0.0.53", name: "bunwasm-cli" },
    ],
    workspace_members: ["path+file:///repo/crates/bunwasm-runtime#0.0.53", "path+file:///repo/crates/bunwasm-cli#0.0.53"],
  };
  expect(rustTestPackages(metadata)).toEqual(["-p", "bunwasm-cli", "-p", "bunwasm-runtime", "-p", "wasmi_core"]);
  expect(rustTestPackages(metadata)).not.toContain("--workspace");
  expect(() => rustTestPackages({ packages: [], workspace_members: ["missing"] })).toThrow("workspace members");
});

test("local quality retains all gates and rejects invalid selections", () => {
  expect(qualityGates([])).toEqual(qualityGates(["--javascript"]).concat(qualityGates(["--native"])));
  expect(qualityGates(["--javascript"])).toEqual(["lint", "types", "unused", "duplicates", "structure", "probes"]);
  expect(qualityGates(["--native"])).toEqual(["rust", "wasi"]);
  expect(() => qualityGates(["--wat"])).toThrow("Usage");
  expect(() => qualityGates(["--javascript", "--native"])).toThrow("Usage");
});

test("type projects have one successful CI owner", () => {
  const manifest = readFileSync(new URL("../package.json", import.meta.url), "utf8");
  const web = readFileSync(new URL("./test-web-host.sh", import.meta.url), "utf8");
  expect(manifest).not.toContain("tsc -p crates/bunwasm-runtime/tsconfig.json &&");
  expect(manifest).not.toContain("&& tsc -p tsconfig.package.json &&");
  expect(web).toContain("tsc -p ../crates/bunwasm-runtime/tsconfig.json");
  expect(quality).toContain("bun run check");
});

test("both WASI feature graphs and the failing lint control stay blocking", () => {
  const wasi = readFileSync(new URL("./quality-wasi.ts", import.meta.url), "utf8");
  expect(wasi.match(/\brun\(command\.concat/g)).toHaveLength(1);
  expect(wasi.match(/await runCargoVerified\(/g)).toHaveLength(1);
  expect(wasi).toContain('["cargo", "clippy", "--locked", "--target", "wasm32-wasip1", "-p", "bunwasm-crypto-sys", "-j", jobs, "--no-deps", "--", "-D", "warnings"]');
  expect(wasi).toContain('"wasm32-wasip1",');
  expect(wasi).toContain('"--no-default-features", "--features", "bunwasm-cli/engine-host,bunwasm-cli/bun-transpiler,bunwasm-cli/bun-build"');
  expect(wasi).toContain('await verifyWasiLint(["cargo", "clippy"');
});

test("cached build inputs are compared before the native gate", () => {
  const inputTimes = checkpoint.indexOf("bun scripts/quality-input-times.ts");
  expect(inputTimes).toBeGreaterThan(checkpoint.indexOf("name: Prepare pinned upstream sources"));
  expect(inputTimes).toBeGreaterThan(checkpoint.indexOf("id: native-cache"));
  expect(inputTimes).toBeGreaterThan(checkpoint.indexOf("name: Build patched WASI sysroot"));
  expect(inputTimes).toBeLessThan(checkpoint.indexOf("bun scripts/quality-rust.ts --checks-only"));
});

test("the full-key native fallback rejects incompatible toolchain and preflight inputs", () => {
  const keys = checkpoint.split("\n").filter(line => /native-v4-/.test(line));
  expect(keys).toHaveLength(3);
  for (const key of keys) {
    for (const input of ["jsc/wasi-jsc.cmake", "scripts/check-cmake-cache.cmake", "scripts/check-wasi-cmake-cache.sh"]) {
      expect(key.slice(0, key.indexOf(" }}-", key.indexOf("hashFiles")))).toContain(`'${input}'`);
    }
  }
  const inputs = cachePatterns(keys[0] ?? "");
  for (const input of ["crates/**", "tests/fixtures/runtime-proc-spawn-requests.json", "scripts/quality*.ts", "scripts/tls-probe*.ts", "checks/native-probe-*.json", "tests/native/tls-probe.cpp"]) expect(inputs).toContain(input);
});

test("the refined Cargo cache keeps Cargo inputs", () => {
  const cargoKeys = producer.split("\n").filter(line => /native-cargo-v2-/.test(line));
  expect(cargoKeys).toHaveLength(3);
  for (const key of cargoKeys) {
    expect(key.includes("scripts/build-wasi-sysroot.ts")).toBe(key.trim().startsWith("key:"));
    expect(key).toContain("jsc/wasi-jsc.cmake");
    expect(key).toContain("scripts/check-cmake-cache.cmake");
    expect(key).not.toContain("scripts/check-wasi-cmake-cache.sh");
    expect(key).not.toContain("scripts/ci-binaryen.ts");
  }
  expect(producer).toContain("if: steps.native-cargo-cache.outputs.cache-matched-key == ''");
  expect(checkpoint).toContain("steps.native-cargo-cache.outputs.cache-matched-key == '' && steps.native-cache.outputs.cache-hit != 'true'");
});

type CacheFiles = Readonly<Record<string, string>>;

function nativeKeyTemplates(namespace: string) {
  const section = namespace === "native-v4" ? checkpoint : producer;
  const lines = section.split("\n").filter(line => line.trim().startsWith(`${namespace}-`) || line.trim().startsWith(`key: ${namespace}-`));
  const [primary, prefix, save] = lines.map(line => line.trim().replace(/^key: /, ""));
  if (!primary || !prefix || !save || lines.length !== 3) throw new Error(`Missing cache keys for ${namespace}`);
  return { primary, prefix, save };
}

function matchingCachePaths(patterns: readonly string[], paths: Iterable<string>): string[] {
  const included = patterns.filter(pattern => !pattern.startsWith("!")).map(pattern => new Bun.Glob(pattern));
  const excluded = patterns.filter(pattern => pattern.startsWith("!")).map(pattern => new Bun.Glob(pattern.slice(1)));
  return Array.from(paths).toSorted().filter(path => included.some(pattern => pattern.match(path)) && !excluded.some(pattern => pattern.match(path)));
}

function fixtureHash(expression: string, files: CacheFiles): string {
  const paths = matchingCachePaths(Array.from(expression.matchAll(/'([^']+)'/g), match => match[1]!), Object.keys(files));
  if (paths.length === 0) return "";
  const digest = createHash("sha256");
  for (const path of paths) digest.update(createHash("sha256").update(files[path]!).digest());
  return digest.digest("hex");
}

function fixtureCacheKey(template: string, files: CacheFiles, image = "20261012.334.1"): string {
  return template.replace(/\$\{\{ (.*?) \}\}/g, (_, expression: string) => {
    if (expression === "runner.os") return "Linux";
    if (expression === "runner.arch") return "X64";
    if (expression === "steps.host-tools.outputs.hash") return image;
    if (expression === "steps.native-inputs.outputs.hash") return "effective-native-inputs";
    if (!expression.startsWith("hashFiles(")) throw new Error(`Unexpected cache expression: ${expression}`);
    return fixtureHash(expression, files);
  });
}

const nativeCargoNamespace = rust.match(/key: (native-cargo-v\d+)-/)![1]!;

const nativeCacheFiles: CacheFiles = {
  "Cargo.toml": '[workspace.package]\nversion = "0.0.51"',
  "Cargo.lock": 'name = "bunwasm-runtime"\nversion = "0.0.51"',
  "crates/bunwasm-runtime/Cargo.toml": 'version.workspace = true',
  "crates/bunwasm-runtime/src/engine_jsc.rs": "old Rust source",
  "crates/bunwasm-runtime/build.rs": "native compiler flags",
  "crates/bunwasm-cli/build.rs": "CLI Cargo build script",
  "third_party/rquickjs-sys/quickjs/quickjs.c": "QuickJS C source",
  "crates/bunwasm-crypto-sys/c/rsa.c": "native C source",
  "crates/bunwasm-jsc/cpp/helpers.cpp": "JSC Cargo C++ helper",
  ".cargo/config.toml": "SQLite compile flags",
  "rust-toolchain.toml": "nightly-2026-09-15",
  ".github/workflows/ci.yml": workflow,
  "env.sh": "SDK/sysroot environment",
  "bun.lock": "installed sysroot builder identity",
  "scripts/build-wasi-sysroot.ts": "sysroot builder",
  "scripts/build-bun-tools.sh": readFileSync(new URL("./build-bun-tools.sh", import.meta.url), "utf8"),
  "scripts/sync-crypto.sh": "BoringSSL source pin",
  "patches/bun/0001.patch": "upstream patch",
  "third_party/zlib-ng/zlib.h.in": "native header",
  "jsc/wasi-jsc.cmake": "WASI C++ toolchain",
  "scripts/check-cmake-cache.cmake": "CMake preflight",
};

function gitFile(revision: string, path: string): string {
  const result = spawnSync("git", ["show", `${revision}:${path}`], { encoding: "utf8" });
  if (result.status !== 0) throw new Error(`Unable to read historical fixture ${revision}:${path}`);
  return result.stdout;
}

const historicalWaffleLock = gitFile("0a9b3d92", "bun.lock");

function changedCacheFile(path: string, contents = "changed"): CacheFiles {
  return { ...nativeCacheFiles, [path]: contents };
}

test("native Cargo patch releases and Rust edits restore a previously saved compatible primary", () => {
  const keys = nativeKeyTemplates(nativeCargoNamespace);
  const saved = fixtureCacheKey(keys.save, nativeCacheFiles);
  expect(saved).toBe(fixtureCacheKey(keys.primary, nativeCacheFiles));
  expect(saved.startsWith(fixtureCacheKey(keys.prefix, nativeCacheFiles))).toBe(true);
  for (const path of ["Cargo.toml", "Cargo.lock", "crates/bunwasm-runtime/Cargo.toml", "crates/bunwasm-runtime/src/engine_jsc.rs"]) {
    const files = changedCacheFile(path, nativeCacheFiles[path]!.replaceAll("0.0.51", "0.0.52") + "\nchanged");
    expect(fixtureCacheKey(keys.primary, files)).not.toBe(saved);
    expect(saved.startsWith(fixtureCacheKey(keys.prefix, files))).toBe(true);
    expect(fixtureCacheKey(keys.save, files)).toBe(fixtureCacheKey(keys.primary, files));
  }
  expect(fixtureCacheKey(keys.primary, changedCacheFile(".git/HEAD"))).toBe(saved);
  expect(saved.startsWith(fixtureCacheKey(keys.prefix, changedCacheFile(".git/HEAD")))).toBe(true);
});

test("native compatibility changes cannot select the prior Cargo cache", () => {
  const keys = nativeKeyTemplates(nativeCargoNamespace);
  const saved = fixtureCacheKey(keys.save, nativeCacheFiles);
  for (const path of Object.keys(nativeCacheFiles).filter(path => !path.includes("Cargo.") && !path.endsWith("engine_jsc.rs") && !["crates/bunwasm-cli/build.rs", "third_party/rquickjs-sys/quickjs/quickjs.c", "scripts/build-bun-tools.sh", "scripts/build-wasi-sysroot.ts", ".github/workflows/ci.yml", "env.sh", "bun.lock"].includes(path))) {
    const files = changedCacheFile(path);
    expect(fixtureCacheKey(keys.primary, files)).not.toBe(saved);
    expect(saved.startsWith(fixtureCacheKey(keys.prefix, files))).toBe(false);
  }
  const sdkChange = changedCacheFile(".github/workflows/ci.yml", workflow.replaceAll("wasi-sdk-34", "wasi-sdk-35"));
  expect(saved.startsWith(fixtureCacheKey(keys.prefix, sdkChange))).toBe(true);
  expect(saved.startsWith(fixtureCacheKey(keys.prefix, nativeCacheFiles).replace("effective-native-inputs", "changed-sdk-environment"))).toBe(false);
  expect(saved.startsWith(fixtureCacheKey(keys.prefix, nativeCacheFiles, "next-image"))).toBe(false);
  expect(saved.startsWith(fixtureCacheKey(keys.prefix, nativeCacheFiles).replace("Linux-X64", "Linux-ARM64"))).toBe(false);
  expect(saved.startsWith(fixtureCacheKey(keys.prefix, nativeCacheFiles).replace("Linux-X64", "macOS-X64"))).toBe(false);
});

for (const namespace of ["native-v4", nativeCargoNamespace]) {
  test(`${namespace} ignores the historical Waffle pin when native inputs are unchanged`, () => {
    const keys = nativeKeyTemplates(namespace);
    const saved = fixtureCacheKey(keys.save, nativeCacheFiles);
    const pinOnly = changedCacheFile("bun.lock", historicalWaffleLock);
    expect(fixtureCacheKey(keys.primary, pinOnly)).toBe(saved);
    expect(fixtureCacheKey(keys.save, pinOnly)).toBe(saved);
    for (const path of ["Cargo.lock", "crates/bunwasm-runtime/src/engine_jsc.rs", "third_party/rquickjs-sys/quickjs/quickjs.c"]) {
      expect(fixtureCacheKey(keys.primary, changedCacheFile(path))).not.toBe(saved);
    }
  });
}

test("the Cargo cache restores compatible dependencies but changes exact identity for audited Cargo source", () => {
  const keys = nativeKeyTemplates(nativeCargoNamespace);
  const saved = fixtureCacheKey(keys.save, nativeCacheFiles);
  for (const path of ["crates/bunwasm-cli/build.rs", "crates/bunwasm-cli/entry-split.c", "third_party/rquickjs-sys/quickjs/quickjs.c"]) {
    const files = changedCacheFile(path);
    expect(fixtureCacheKey(keys.primary, files)).not.toBe(saved);
    expect(saved.startsWith(fixtureCacheKey(keys.prefix, files))).toBe(true);
    expect(fixtureCacheKey(keys.save, files)).toBe(fixtureCacheKey(keys.primary, files));
  }
  for (const path of [".cargo/config.toml", "rust-toolchain.toml", "patches/bun/0001.patch", "third_party/zlib-ng/zlib.h.in", "third_party/rquickjs-sys/build.rs", "third_party/rquickjs-sys/quickjs/quickjs.h", "crates/bunwasm-runtime/build.rs", "crates/bunwasm-crypto-sys/c/rsa.c", "scripts/check-cmake-cache.cmake"]) {
    expect(saved.startsWith(fixtureCacheKey(keys.prefix, changedCacheFile(path)))).toBe(false);
  }
  expect(saved).toContain("effective-native-inputs");
  expect(saved.startsWith(fixtureCacheKey(keys.prefix, nativeCacheFiles).replace("effective-native-inputs", "incompatible-environment"))).toBe(false);
});

test("the source partition cannot reuse old source-containing Cargo prefixes", () => {
  const keys = nativeKeyTemplates(nativeCargoNamespace);
  const previous = keys.save.replaceAll(/, '!([^']+)'/g, "");
  expect(previous).not.toBe(keys.save);
  expect(fixtureCacheKey(previous, nativeCacheFiles).startsWith(fixtureCacheKey(keys.prefix, nativeCacheFiles))).toBe(false);
});

test("old Cargo-first keys cannot use the new compatibility prefix, and fallback never overlays a match", () => {
  const old = nativeKeyTemplates("native-v4");
  const keys = nativeKeyTemplates(nativeCargoNamespace);
  const oldSaved = fixtureCacheKey(old.save, nativeCacheFiles);
  expect(oldSaved.startsWith(fixtureCacheKey(old.prefix, changedCacheFile("Cargo.lock")))).toBe(false);
  expect(oldSaved.startsWith(fixtureCacheKey(keys.prefix, nativeCacheFiles))).toBe(false);
  expect(rust).toContain("if: steps.native-cargo-cache.outputs.cache-matched-key == ''");
  expect(rust).toContain("steps.native-cargo-cache.outputs.cache-matched-key == ''");
  expect(rust).toContain("steps.native-cargo-cache.outputs.cache-matched-key == '' && steps.native-cache.outputs.cache-hit != 'true'");
});

test("crypto declares the toolchain and CMake preflight as Cargo build inputs", () => {
  const build = readFileSync(new URL("../crates/bunwasm-crypto-sys/build.rs", import.meta.url), "utf8");
  expect(build).toContain('println!("cargo:rerun-if-changed=../../jsc/wasi-jsc.cmake")');
  expect(build).toContain('println!("cargo:rerun-if-changed={}", guard.display())');
  const cargoKey = rust.split("\n").find(line => /native-cargo-v2-/.test(line))!;
  expect(cargoKey).toContain("jsc/wasi-jsc.cmake");
  expect(cargoKey).toContain("scripts/check-cmake-cache.cmake");
  const times = readFileSync(new URL("./quality-input-times.ts", import.meta.url), "utf8");
  expect(times).toContain('"jsc/wasi-jsc.cmake"');
  expect(times).toContain('"tests/fixtures/runtime-proc-spawn-requests.json"');
});

test("merged main keeps its CMake and package identity checks with one owner each", () => {
  expect(workflow.match(/bun scripts\/test-checks\.ts cmake/g)).toHaveLength(1);
  expect(workflow.match(/bun scripts\/test-checks\.ts package-extra/g)).toHaveLength(1);
  for (const job of ["guests", "runtime", "fixtures"]) expect(workflow.match(new RegExp(`^  ${job}:$`, "gm"))).toHaveLength(1);
  expect(workflow).not.toContain("continue-on-error");
});

test("CMake preflight has one always-on lightweight owner, independent of native selection", () => {
  expect(quality).toContain("run: bun scripts/test-checks.ts cmake");
  expect(quality).toContain("sudo apt-get install -y cmake ninja-build g++");
  expect(quality).toContain("    needs: selection");
  expect(quality).not.toMatch(/^ {4}if:/m);
  expect(rust).not.toContain("scripts/cmake-cache.test.ts");
});

test("apt setup sends every regional Ubuntu mirror to the main HTTPS archive", () => {
  const script = new URL("../.github/scripts/apt-main-archive.sh", import.meta.url).pathname;
  const action = readFileSync(new URL("../.github/actions/browser-deps/action.yml", import.meta.url), "utf8");
  expect(action).toContain('sudo bash "$GITHUB_WORKSPACE/.github/scripts/apt-main-archive.sh"');
  const root = mkdtempSync(join(tmpdir(), "bun-wasm-browser-apt-"));
  try {
    const apt = join(root, "etc/apt");
    mkdirSync(join(apt, "sources.list.d"), { recursive: true });
    const mirrors = join(apt, "apt-mirrors.txt");
    const sources = join(apt, "sources.list.d/ubuntu.sources");
    const ubuntuSources = "Types: deb\nURIs: http://archive.ubuntu.com/ubuntu/\nSuites: resolute\n\nTypes: deb\nURIs: http://security.ubuntu.com/ubuntu/\nSuites: resolute-security\n";
    // Runner images point straight at a regional host too, not only through the mirror list.
    const regionalSources = "Types: deb\nURIs: http://us-east-2.ec2.archive.ubuntu.com/ubuntu/\nSuites: resolute\n";
    const unrelated = "http://azureXarchiveXubuntuXcom/ubuntu/\tpriority:5\nhttps://ppa.launchpadcontent.net/x/ubuntu\tpriority:6\n";
    writeFileSync(mirrors, "http://azure.archive.ubuntu.com/ubuntu/\tpriority:1\nhttp://us-east-2.ec2.archive.ubuntu.com/ubuntu/\tpriority:1\nhttps://security.ubuntu.com/ubuntu/\tpriority:3\n" + unrelated);
    writeFileSync(sources, ubuntuSources);
    writeFileSync(join(apt, "sources.list.d/regional.sources"), regionalSources);
    const run = () => spawnSync("bash", [script, root], { encoding: "utf8" });
    const result = run();
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("apt archive host: https://archive.ubuntu.com/ubuntu");
    expect(result.stdout).not.toMatch(/https?:\/\/[a-z0-9.-]+\.archive\.ubuntu\.com/);
    const rewritten = "https://archive.ubuntu.com/ubuntu/\tpriority:1\nhttps://archive.ubuntu.com/ubuntu/\tpriority:1\nhttps://security.ubuntu.com/ubuntu/\tpriority:3\n" + unrelated;
    expect(readFileSync(mirrors, "utf8")).toBe(rewritten);
    expect(readFileSync(sources, "utf8")).toBe(ubuntuSources.replaceAll("http:", "https:"));
    expect(readFileSync(join(apt, "sources.list.d/regional.sources"), "utf8")).toBe(regionalSources.replace("http://us-east-2.ec2.archive", "https://archive"));
    expect(run().status).toBe(0);
    expect(readFileSync(mirrors, "utf8")).toBe(rewritten);
    // Images without a mirror list or a sources directory still pass.
    rmSync(apt, { recursive: true });
    mkdirSync(apt, { recursive: true });
    expect(run().status).toBe(0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("browser dependency reports fail closed and retain every missing package", () => {
  expect(missingPackages("All system dependencies are installed.\n")).toEqual([]);
  expect(missingPackages("Missing system dependencies (2):\n  fonts-noto-color-emoji\n  libcodec2-1.2\n")).toEqual(["fonts-noto-color-emoji", "libcodec2-1.2"]);
  expect(() => missingPackages("Missing system dependencies (2):\n  libcodec2-1.2\n")).toThrow("Invalid");
  expect(() => missingPackages("Missing system dependencies (1):\n  --allow-unauthenticated\n")).toThrow("Invalid");
  expect(() => missingPackages("apt simulation failed")).toThrow("Unexpected");
});

test("apt prefetch uses signed-index SHA256 hashes and preserves mirror resolution", () => {
  const hash = "a".repeat(64);
  const uri = "mirror+file:/etc/apt/apt-mirrors.txt/pool/main/a/archive.deb";
  const row = `'${uri}' archive_1.0_amd64.deb 42 SHA256:${hash}`;
  expect(parseArchives(`Reading package lists...\n${row}\n`)).toEqual([{ uri, filename: "archive_1.0_amd64.deb", size: 42, sha256: hash }]);
  expect(parseArchives(row.replace(uri, "https://archive.ubuntu.com/ubuntu/pool/main/a/archive.deb"))).toHaveLength(1);
  expect(() => parseArchives(row.replace("SHA256:", "MD5Sum:"))).toThrow("SHA256");
  expect(() => parseArchives(row.replace("archive_1.0_amd64.deb", "../archive.deb"))).toThrow("SHA256");
  expect(() => parseArchives(row.replace(uri, "http://azure.archive.ubuntu.com/ubuntu/pool/main/a/archive.deb"))).toThrow("transport");
  expect(() => parseArchives(row.replace(" 42 ", " 0 "))).toThrow("size");
});

test("apt prefetch accepts x86-64-v3 security archives only after HTTPS selection", () => {
  // Shape printed by the AWS-hosted ubuntu-26.04 image (20261111.82.6), whose sources list the security pocket directly.
  const hash = "b".repeat(64);
  const path = "ubuntu/pool/main/g/gst-plugins-base1.0/libgstreamer-plugins-base1.0-0_1.28.2-1ubuntu0.3_amd64v3.deb";
  const row = (uri: string) => `'${uri}' libgstreamer-plugins-base1.0-0_1.28.2-1ubuntu0.3_amd64v3.deb 912034 SHA256:${hash}`;
  expect(parseArchives(row(`https://security.ubuntu.com/${path}`))).toEqual([{
    uri: `https://security.ubuntu.com/${path}`, filename: "libgstreamer-plugins-base1.0-0_1.28.2-1ubuntu0.3_amd64v3.deb", size: 912034, sha256: hash,
  }]);
  expect(() => parseArchives(row(`http://security.ubuntu.com/${path}`))).toThrow(".github/actions/browser-deps");
});

test("prefetch starts a bounded batch before waiting, unlike serial apt downloads", async () => {
  const started: number[] = [];
  const release: (() => void)[] = [];
  const download = (item: number) => new Promise<void>(resolve => {
    started.push(item);
    release.push(resolve);
  });
  const result = inBatches([1, 2, 3, 4, 5], 3, download);
  expect(started).toEqual([1, 2, 3]);
  for (const resolve of release.splice(0)) resolve();
  await Bun.sleep(0);
  expect(started).toEqual([1, 2, 3, 4, 5]);
  for (const resolve of release) resolve();
  await result;
});

test("failed prefetch waits for active downloads and never starts the next batch", async () => {
  const started: number[] = [];
  let settled = false;
  const download = async (item: number) => {
    started.push(item);
    if (item === 1) throw new Error("hash mismatch");
    await Bun.sleep(5);
    settled = true;
  };
  await expect(inBatches([1, 2, 3], 2, download)).rejects.toThrow("hash mismatch");
  expect(started).toEqual([1, 2]);
  expect(settled).toBe(true);
  await expect(inBatches([], 0, download)).rejects.toThrow("positive concurrency");
});

for (const cached of ["verified archive", "tampered archive", "truncated", "missing"]) {
  test(`apt prefetch verifies ${cached} cache contents before reuse`, async () => {
    const directory = mkdtempSync(join(tmpdir(), "bun-wasm-browser-cache-"));
    try {
      const contents = "verified archive";
      const filename = "archive_1.0_amd64.deb";
      const target = join(directory, filename);
      const archive = { uri: "https://example.invalid/archive.deb", filename, size: contents.length, sha256: new Bun.CryptoHasher("sha256").update(contents).digest("hex") };
      if (cached !== "missing") writeFileSync(target, cached);
      if (cached === "tampered archive") expect(cached.length).toBe(archive.size);
      let downloads = 0;
      const download = async () => {
        expect(await Bun.file(target).exists()).toBe(false);
        downloads++;
        writeFileSync(target, contents);
      };
      await prefetchArchive(archive, directory, download);
      expect(downloads).toBe(cached === contents ? 0 : 1);
      expect(readFileSync(target, "utf8")).toBe(contents);
      await prefetchArchive(archive, directory, download);
      expect(downloads).toBe(cached === contents ? 0 : 1);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
}

test("apt prefetch rejects a same-size download with the wrong SHA256", async () => {
  const directory = mkdtempSync(join(tmpdir(), "bun-wasm-browser-cache-"));
  try {
    const filename = "archive_1.0_amd64.deb";
    const contents = "verified archive";
    const archive = { uri: "https://example.invalid/archive.deb", filename, size: contents.length, sha256: new Bun.CryptoHasher("sha256").update(contents).digest("hex") };
    await expect(prefetchArchive(archive, directory, async () => {
      writeFileSync(join(directory, filename), "tampered archive");
    })).rejects.toThrow("APT archive verification failed");
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

for (const fail of [false, true]) {
  test(`apt plans against an empty archive directory and cleans up on ${fail ? "failure" : "success"}`, async () => {
    const directory = mkdtempSync(join(tmpdir(), "bun-wasm-browser-plan-"));
    try {
      writeFileSync(join(directory, "cached.deb"), "untrusted cache");
      const install = ["install", "-o", `Dir::Cache::archives=${directory}`, "libexample"];
      const run = (args: string[], capture = false) => {
        expect(capture).toBe(true);
        expect(args.slice(0, 2)).toEqual(["--print-uris", "--download-only"]);
        expect(args.slice(2, -2)).toEqual(install);
        const override = args.at(-1) ?? "";
        expect(override).toStartWith("Dir::Cache::archives=");
        const empty = override.slice("Dir::Cache::archives=".length);
        expect(empty).not.toBe(directory);
        expect(readdirSync(empty)).toEqual([]);
        writeFileSync(join(empty, "lock"), "");
        if (fail) throw new Error("apt planning failed");
        return "";
      };
      const plan = planArchives(install, directory, run);
      if (fail) await expect(plan).rejects.toThrow("apt planning failed");
      if (!fail) expect(await plan).toEqual([]);
      expect(readdirSync(directory)).toEqual(["cached.deb"]);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
}

test("package preparation builds once, and non-package installs skip lifecycle builds", () => {
  expect(quality).toContain("bun run prepare");
  expect(quality).toContain("bun run check");
  expect(quality).not.toContain("run: bun run build");
  expect(quality).toContain('bun "$GITHUB_WORKSPACE/scripts/ci-install.ts" --frozen-lockfile --ignore-scripts');
  expect(rust).toContain('bun "$GITHUB_WORKSPACE/scripts/ci-install.ts" --frozen-lockfile --ignore-scripts');
});

test("the WASI lint probe cannot dirty release build timestamps", () => {
  const gates = checkpoint.indexOf("bun scripts/quality-rust.ts --checks-only");
  const restore = checkpoint.indexOf("bun scripts/quality-input-times.ts", gates);
  expect(restore).toBeGreaterThan(gates);
  expect(restore).toBeLessThan(checkpoint.indexOf("cargo test --locked --release", gates));
});

test("the process fixtures are bundled once, and every browser runs the programs of one build", () => {
  const webBrowser = workflowJob("web-browser");
  expect(webBrowser).toContain("bun scripts/ci-process-bundles.ts");
  expect(webBrowser).toContain("BUN_WASM_PROCESS_BUNDLES:");
  expect(webBrowser).toContain("--frozen-lockfile --linker=isolated");
  expect(workflow.match(/bash scripts\/build-bun-browser\.sh/g)).toHaveLength(1);
  const fixtures = workflowJob("fixtures");
  expect(fixtures).toContain("needs: [selection, guests]");
  expect(fixtures).toContain("browser: [chromium, firefox, webkit]");
  expect(fixtures).toContain("name: browser-program");
  expect(fixtures).toContain("bun tests/browser/run.ts --browser ${{ matrix.browser }}");
  expect(fixtures).not.toContain("build-bun-");
});

for (const job of ["native-quality", "guests", "runtime"]) {
  test(`${job} host version reports drain producers and preserve their failures`, () => {
    const jobs = workflowField(Bun.YAML.parse(workflow), "jobs");
    const steps = workflowField(workflowField(jobs, job), "steps");
    if (!Array.isArray(steps)) throw new Error("Missing workflow steps");
    const step = steps.find((step: unknown) => typeof step === "object" && step !== null && "id" in step && step.id === "host-tools");
    const source = workflowString(workflowField(step, "run"));
    for (const [prefix, expected] of [['"$tool" --version |', "first\nsecond\n"], ["ldd --version |", "first\n"]] as const) {
      const pipeline = source.split("\n").find(line => line.trim().startsWith(prefix));
      if (!pipeline) throw new Error("Missing version report pipeline");
      const setup = "version() { printf 'first\\nsecond\\n'; sleep 0.02; printf 'later\\n'; return \"$RESULT\"; }; tool=version; ldd() { version; }; ";
      const success = spawnSync("bash", ["-euo", "pipefail", "-c", setup + pipeline], { encoding: "utf8", env: { ...process.env, RESULT: "0" } });
      expect(success.status, success.stderr).toBe(0);
      expect(success.stdout).toBe(expected);
      const failure = spawnSync("bash", ["-euo", "pipefail", "-c", setup + pipeline], { encoding: "utf8", env: { ...process.env, RESULT: "7" } });
      expect(failure.status).toBe(7);
      expect(failure.stdout).toBe(expected);
    }
  });

  test(`${job} host version reports ignore Ubuntu glibc package revisions`, () => {
    const jobs = workflowField(Bun.YAML.parse(workflow), "jobs");
    const steps = workflowField(workflowField(jobs, job), "steps");
    if (!Array.isArray(steps)) throw new Error("Missing workflow steps");
    const step = steps.find((step: unknown) => typeof step === "object" && step !== null && "id" in step && step.id === "host-tools");
    const pipeline = workflowString(workflowField(step, "run")).split("\n").find(line => line.trim().startsWith("ldd --version |"));
    if (!pipeline) throw new Error("Missing glibc version pipeline");
    // Runner image rollouts put jobs of one run on different revisions of the same glibc.
    const reports = ["2.43-2ubuntu2.4", "2.43-2ubuntu2.7"].map(revision => {
      const setup = `ldd() { printf 'ldd (Ubuntu GLIBC ${revision}) 2.43\\nCopyright (C) 2026 Free Software Foundation, Inc.\\n'; }; `;
      return spawnSync("bash", ["-euo", "pipefail", "-c", setup + pipeline], { encoding: "utf8" }).stdout;
    });
    expect(reports).toEqual(["2.43\n", "2.43\n"]);
  });
}

test("Rust build caches follow host tool versions, not the runner image", () => {
  expect(rust).not.toContain("ImageVersion");
  const step = producer.indexOf("name: Identify host build tools");
  expect(step).toBeGreaterThan(producer.indexOf("name: Install native build tools"));
  expect(step).toBeLessThan(producer.indexOf("id: native-cargo-cache"));
  expect(step).toBeLessThan(producer.indexOf("id: sysroot-cache"));
  const cacheKeys = ["native-v4", nativeCargoNamespace].flatMap(namespace => Object.values(nativeKeyTemplates(namespace)));
  expect(cacheKeys).toHaveLength(6);
  for (const key of cacheKeys) expect(key).toContain("steps.host-tools.outputs.hash");
});

test("native cache stays bounded per input revision, and the SDK is not copied per lock", () => {
  expect(checkpoint).toContain("uses: actions/cache/restore@v4\n        id: native-cache");
  expect(producer).toContain("uses: actions/cache/restore@v4\n        id: native-cargo-cache");
  const checkpointSaves = checkpoint.split("\n      - ").filter(step => step.includes("uses: actions/cache/save@v4"));
  const checkerSaves = checkpointSaves.filter(step => step.startsWith("name: Save completed Rust dependency checker setup\n"));
  expect(checkerSaves).toHaveLength(1);
  expect(checkerSaves[0]).toContain("path: ${{ env.CARGO_HOME }}/bin/cargo-machete");
  expect(producer).not.toContain("github.run_id");
  expect(producer).toContain("steps.native-cargo-cache.outputs.cache-matched-key == ''");
  for (const key of nativeCacheExpressions()) {
    expect(key).not.toContain("github.run_id");
    expect(key).not.toContain("github.run_attempt");
  }
  const sdkKey = producer.split("\n").find(line => line.includes("key: wasi-sdk-"))!;
  expect(sdkKey).not.toContain("hashFiles");
  expect(sdkKey).not.toContain("steps.host-tools.outputs.hash");
  expect(producer).toContain("path: ${{ env.WASM_TOOLS }}/bun-wasm-sysroot-patched");
});

test("preinstalled native tools skip apt and fallback leaves the regional mirrors", () => {
  for (const section of [quality, checkpoint]) {
    expect(section).toContain("if command -v cmake");
    expect(section.indexOf("then exit 0; fi")).toBeLessThan(section.indexOf("sudo apt-get update"));
    expect(section.indexOf("apt-main-archive.sh")).toBeGreaterThan(section.indexOf("then exit 0; fi"));
    expect(section.indexOf("apt-main-archive.sh")).toBeLessThan(section.indexOf("sudo apt-get update"));
  }
});

test("every apt install first leaves the regional Ubuntu mirrors", () => {
  const files = [".github/workflows/ci.yml"].concat(Array.from(new Bun.Glob(".github/actions/*/action.yml").scanSync(new URL("..", import.meta.url).pathname)));
  for (const file of files) {
    const text = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
    for (const [index] of Array.from(text.matchAll(/sudo apt-get update/g), match => [match.index] as const)) {
      const before = text.slice(Math.max(0, text.lastIndexOf("run: |", index)), index);
      expect(before, `${file} runs apt-get update without apt-main-archive.sh`).toContain("apt-main-archive.sh");
    }
  }
});

test("Binaryen is pinned by its archive, and only the full native key follows it", () => {
  const keys = checkpoint.split("\n").filter(line => /key: (?:binaryen-133|native-v4)|^\s+native-v4/.test(line));
  expect(keys).toHaveLength(4);
  expect(checkpoint).toContain("path: ${{ env.WASM_TOOLS }}/binaryen-version_133-x86_64-linux.tar.gz");
  for (const key of keys) expect(key).toContain("'scripts/ci-binaryen.ts'");
  expect(producer.split("\n").filter(line => /native-cargo-v2-/.test(line)).every(line => !line.includes("scripts/ci-binaryen.ts"))).toBe(true);
});

function workflowField(value: unknown, key: string): unknown {
  if (typeof value !== "object" || value === null || !(key in value)) throw new Error(`Missing workflow field: ${key}`);
  return Reflect.get(value, key);
}

function workflowString(value: unknown): string {
  if (typeof value !== "string") throw new Error("Expected workflow string");
  return value;
}

function cacheStepExpressions(step: unknown): string[] {
  if (!step || typeof step !== "object" || !("uses" in step)) return [];
  if (typeof step.uses !== "string" || !step.uses.startsWith("actions/cache/")) return [];
  const settings = workflowField(step, "with");
  if (!settings || typeof settings !== "object") throw new Error("Missing cache settings");
  return ["key", "restore-keys"].flatMap(key => key in settings ? [workflowString(Reflect.get(settings, key))] : []);
}

function nativeCacheExpressions(): string[] {
  const parsed: unknown = Bun.YAML.parse(workflow);
  const jobs = workflowField(parsed, "jobs");
  return ["native-quality", "guests"].flatMap(id => {
    const steps: unknown = workflowField(workflowField(jobs, id), "steps");
    if (!Array.isArray(steps)) throw new Error(`Missing ${id} steps`);
    return steps.flatMap(cacheStepExpressions);
  });
}

function nativeWorkflowStep(key: string, value: string, job = "guests"): unknown {
  const parsed: unknown = Bun.YAML.parse(workflow);
  const steps: unknown = workflowField(workflowField(workflowField(parsed, "jobs"), job), "steps");
  if (!Array.isArray(steps)) throw new Error(`Expected ${job} steps`);
  const matches = steps.filter((item: unknown) => typeof item === "object" && item !== null && key in item && Reflect.get(item, key) === value);
  expect(matches).toHaveLength(1);
  return matches[0];
}

const wasmToolsArchive = "wasm-tools-1.262.0-x86_64-linux.tar.gz";
const wasmToolsSetupName = "Install pinned wasm-tools";

function wasmToolsSetup(): string {
  return workflowString(workflowField(nativeWorkflowStep("name", wasmToolsSetupName), "run"));
}

test("split producer wasm-tools setup is pinned, cached and unconditional before native gates", () => {
  const step = nativeWorkflowStep("name", wasmToolsSetupName);
  expect(step).not.toHaveProperty("if");
  expect(workflowField(step, "shell")).toBe(boatShell);
  const cache = workflowField(nativeWorkflowStep("id", "wasm-tools-cache"), "with");
  expect(workflowField(cache, "path")).toBe("${{ env.WASM_TOOLS }}/" + wasmToolsArchive);
  expect(workflowField(cache, "key")).toBe("wasm-tools-1.262.0-${{ runner.os }}-${{ runner.arch }}");
  const script = wasmToolsSetup();
  expect(script).toContain(`https://github.com/bytecodealliance/wasm-tools/releases/download/v1.262.0/${wasmToolsArchive}`);
  expect(script).toContain("655b8df67d54c3ef9b52fc237c4e94bbfbb5f5f43825245cb0940a7002a9ed65");
  expect(script).toContain('wasm-tools 1.262.0 (e22db44da 2026-10-13)');
  expect(script.indexOf("sha256sum --check")).toBeLessThan(script.indexOf("tar -xzf"));
  expect(script.indexOf("--version")).toBeLessThan(script.indexOf('>> "$GITHUB_PATH"'));
  expect(producer.indexOf(`name: ${wasmToolsSetupName}`)).toBeLessThan(producer.indexOf("name: Build patched WASI sysroot"));
  for (const path of ["build-bun-core.sh", "build-engine-quickjs.sh"]) {
    expect(readFileSync(join(import.meta.dir, path), "utf8")).toContain("wasm-tools validate");
  }
});

function runPinnedCliSetup(archiveName: string, script: string, contents?: string) {
  const directory = mkdtempSync(join(tmpdir(), "bun-wasm-validator-"));
  try {
    const bin = join(directory, "bin");
    const tools = join(directory, "tools");
    const trace = join(directory, "trace");
    const githubPath = join(directory, "github-path");
    mkdirSync(bin);
    mkdirSync(tools);
    writeFileSync(githubPath, "");
    writeFileSync(join(bin, "bun"), '#!/bin/sh\necho release-download >> "$TRACE"\nexit 23\n', { mode: 0o700 });
    writeFileSync(join(bin, "tar"), '#!/bin/sh\necho tar >> "$TRACE"\nexit 29\n', { mode: 0o700 });
    if (contents !== undefined) writeFileSync(join(tools, archiveName), contents);
    const result = spawnSync("/bin/bash", ["--noprofile", "--norc", "-euo", "pipefail", "-c", script], {
      env: { ...process.env, PATH: `${bin}:/usr/bin:/bin`, WASM_TOOLS: tools, GITHUB_WORKSPACE: directory, GITHUB_PATH: githubPath, TRACE: trace }, encoding: "utf8",
    });
    return { status: result.status, stderr: result.stderr, stdout: result.stdout, files: readdirSync(tools), path: readFileSync(githubPath, "utf8"), calls: existsSync(trace) ? readFileSync(trace, "utf8") : "" };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test("wasm-tools cold download failure stops before extraction or PATH publication", () => {
  const result = runPinnedCliSetup(wasmToolsArchive, wasmToolsSetup());
  expect(result.status).toBe(23);
  expect(result.calls).toBe("release-download\n");
  expect(result.files).toEqual([]);
  expect(result.path).toBe("");
});

for (const contents of ["corrupt cached validator", ""]) {
  test(`wasm-tools ${contents ? "corrupt" : "empty"} cache hit fails checksum before extraction or execution`, () => {
    const result = runPinnedCliSetup(wasmToolsArchive, wasmToolsSetup(), contents);
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("FAILED");
    expect(result.calls).toBe("");
    expect(result.files).toEqual([wasmToolsArchive]);
    expect(result.path).toBe("");
  });
}

const wasmtimeArchive = "wasmtime-v49.0.3-x86_64-linux.tar.xz";
function wasmtimeSetup(): string {
  return workflowString(workflowField(nativeWorkflowStep("name", "Install pinned Wasmtime"), "run"));
}

test("Wasmtime is pinned and cached, then fixture commands are checked before native compilation", () => {
  const step = nativeWorkflowStep("name", "Install pinned Wasmtime");
  expect(step).not.toHaveProperty("if");
  const cache = workflowField(nativeWorkflowStep("id", "wasmtime-cache"), "with");
  expect(workflowField(cache, "path")).toBe("${{ env.WASM_TOOLS }}/" + wasmtimeArchive);
  expect(workflowField(cache, "key")).toBe("wasmtime-49.0.3-${{ runner.os }}-${{ runner.arch }}");
  const script = wasmtimeSetup();
  expect(script).toContain(`https://github.com/bytecodealliance/wasmtime/releases/download/v49.0.3/${wasmtimeArchive}`);
  expect(script).toContain("4001225413f208345b980525f31c4080e1873808b38d0ddc7918497340667fbb");
  expect(script.indexOf("sha256sum --check")).toBeLessThan(script.indexOf("tar -xJf"));
  expect(script.indexOf("--version")).toBeLessThan(script.indexOf('>> "$GITHUB_PATH"'));
  expect(workflowField(nativeWorkflowStep("name", "Check transpiler example command prerequisites"), "run")).toBe("bash scripts/test-transpiler-example.sh --check-tools");
  expect(producer.indexOf("name: Check transpiler example command prerequisites")).toBeLessThan(producer.indexOf("name: Build patched WASI sysroot"));
  expect(readFileSync(join(import.meta.dir, "build.sh"), "utf8")).toContain('"$root/scripts/test-transpiler-example.sh"');
});

test("Wasmtime download failure cannot extract or publish PATH", () => {
  const result = runPinnedCliSetup(wasmtimeArchive, wasmtimeSetup());
  expect(result.status).toBe(23);
  expect(result.calls).toBe("release-download\n");
  expect(result.files).toEqual([]);
  expect(result.path).toBe("");
});

for (const contents of ["corrupt cached Wasmtime", ""]) test(`Wasmtime ${contents ? "corrupt" : "empty"} cache fails before extraction`, () => {
  const result = runPinnedCliSetup(wasmtimeArchive, wasmtimeSetup(), contents);
  expect(result.status).toBe(1);
  expect(result.stdout).toContain("FAILED");
  expect(result.calls).toBe("");
  expect(result.files).toEqual([wasmtimeArchive]);
  expect(result.path).toBe("");
});

function nativeCacheContract(id: string, saveName: string, job = id === "native-cache" ? "native-quality" : "guests") {
  const restore = nativeWorkflowStep("id", id, job);
  const save = nativeWorkflowStep("name", saveName, job);
  const inputs = workflowField(restore, "with");
  return {
    primary: workflowString(workflowField(inputs, "key")),
    prefix: workflowString(workflowField(inputs, "restore-keys")).trim(),
    save: workflowString(workflowField(workflowField(save, "with"), "key")),
    condition: workflowString(workflowField(save, "if")),
    restorePath: workflowField(inputs, "path"),
    savePath: workflowField(workflowField(save, "with"), "path"),
  };
}

function cacheCondition(condition: string, outputs: Readonly<Record<string, string>>, succeeded: boolean, cancelled = false): boolean {
  const explicit = condition.includes("!cancelled()");
  const expression = condition.replace(/^\$\{\{ /, "").replace(/ \}\}$/, "");
  return !cancelled && (succeeded || explicit) && expression.split(" && ").every(clause => {
    if (clause === "!cancelled()") return true;
    const group = /^\((.*)\)$/.exec(clause);
    if (group) return group[1]!.split(" || ").some(option => comparison(option, outputs));
    return comparison(clause, outputs);
  });
}

function comparison(clause: string, outputs: Readonly<Record<string, string>>): boolean {
  const match = /^(steps\.[\w-]+\.outputs\.[\w-]+|github\.(?:event_name|ref)) (==|!=) '([^']*)'$/.exec(clause);
  if (!match || !(match[1]! in outputs)) throw new Error(`Unsupported cache condition: ${clause}`);
  return match[2] === "==" ? outputs[match[1]!] === match[3] : outputs[match[1]!] !== match[3];
}

test("native Cargo snapshots reuse a compatible seed across source identities", () => {
  const contract = nativeCacheContract("native-cargo-cache", "Save the refined native Cargo cache once per input revision");
  const keys = nativeKeyTemplates(nativeCargoNamespace);
  const saved = fixtureCacheKey(keys.save, nativeCacheFiles);
  const outputs = {
    "github.event_name": "push", "github.ref": "refs/heads/main",
    "steps.native-cargo-cache.outputs.cache-hit": "false",
    "steps.native-cargo-cache.outputs.cache-matched-key": saved,
  };
  for (const path of ["crates/bunwasm-runtime/src/engine_jsc.rs", "scripts/build-bun-tools.sh", ".github/workflows/ci.yml"]) {
    const changed = changedCacheFile(path);
    expect(fixtureCacheKey(keys.primary, changed)).not.toBe(saved);
    expect(saved.startsWith(fixtureCacheKey(keys.prefix, changed))).toBe(true);
    expect(cacheCondition(contract.condition, outputs, true), path).toBe(false);
  }
  const incompatible = changedCacheFile("crates/bunwasm-crypto-sys/c/rsa.c");
  expect(saved.startsWith(fixtureCacheKey(keys.prefix, incompatible))).toBe(false);
  expect(cacheCondition(contract.condition, { ...outputs, "steps.native-cargo-cache.outputs.cache-matched-key": "" }, true)).toBe(true);
  expect(cacheCondition(contract.condition, { ...outputs, "steps.native-cargo-cache.outputs.cache-matched-key": "" }, false)).toBe(false);
});

test("parsed native cache guards distinguish exact, prefix and missing restores after successful gates", () => {
  const fallback = workflowString(workflowField(nativeWorkflowStep("id", "native-cache", "native-quality"), "if"));
  const cargo = workflowString(workflowField(nativeWorkflowStep("name", "Save the refined native Cargo cache once per input revision"), "if"));
  const checkpointSave = workflowString(workflowField(nativeWorkflowStep("name", "Save the native quality checkpoint", "native-quality"), "if"));
  const states = [
    { v2: "exact", v4: "not-run", expected: [false, false, false] },
    { v2: "prefix", v4: "not-run", expected: [false, false, false] },
    { v2: "miss", v4: "exact", expected: [true, true, false] },
    { v2: "miss", v4: "prefix", expected: [true, true, true] },
    { v2: "miss", v4: "miss", expected: [true, true, true] },
  ];
  for (const { v2, v4, expected } of states) {
    const outputs = {
      "steps.native-cargo-cache.outputs.cache-matched-key": v2 === "miss" ? "" : `saved-${v2}`,
      "steps.native-cargo-cache.outputs.cache-hit": String(v2 === "exact"),
      "steps.native-cache.outputs.cache-hit": v4 === "not-run" ? "" : String(v4 === "exact"),
      "github.event_name": "push",
      "github.ref": "refs/heads/main",
      "steps.native-producers.outputs.native-ready": "true",
      "steps.tls-artifact.outputs.tls-sha256": "a".repeat(64),
    };
    expect([fallback, cargo, checkpointSave].map(condition => cacheCondition(condition, outputs, true))).toEqual(expected);
    expect([cargo, checkpointSave].map(condition => cacheCondition(condition, outputs, false))).toEqual([false, expected[2]!]);
    expect([cargo, checkpointSave].map(condition => cacheCondition(condition, outputs, true, true))).toEqual([false, false]);
    expect(cacheCondition(checkpointSave, { ...outputs, "steps.native-producers.outputs.native-ready": "" }, false)).toBe(false);
    expect(cacheCondition(checkpointSave, { ...outputs, "steps.tls-artifact.outputs.tls-sha256": "" }, true)).toBe(false);
    expect(cacheCondition(cargo, { ...outputs, "github.event_name": "pull_request" }, true)).toBe(false);
  }
});

function cachePatterns(template: string): string[] {
  return Array.from(template.matchAll(/hashFiles\(([^)]+)\)/g)).flatMap(match =>
    Array.from((match[1] ?? "").matchAll(/'([^']+)'/g), part => part[1] ?? ""));
}

function nativeCacheInputs(template: string): Map<string, Buffer> {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const paths = new Set(cachePatterns(template).filter(pattern => !pattern.startsWith("!")).flatMap(pattern =>
    Array.from(new Bun.Glob(pattern).scanSync({ cwd: root, onlyFiles: true, dot: true }))));
  return new Map(Array.from(paths, path => [path, readFileSync(join(root, path))]));
}

function expandNativeKey(template: string, inputs: ReadonlyMap<string, Buffer>): string {
  return template.replace(/\$\{\{\s*(.*?)\s*\}\}/g, (_whole: string, expression: string) => {
    if (expression === "runner.os") return "Linux";
    if (expression === "runner.arch") return "X64";
    if (expression === "steps.host-tools.outputs.hash") return "20261012.334.1";
    if (expression === "steps.native-inputs.outputs.hash") return "effective-native-inputs";
    if (!expression.startsWith("hashFiles(")) throw new Error(`Unexpected cache expression: ${expression}`);
    const paths = matchingCachePaths(cachePatterns(`\${{ ${expression} }}`), inputs.keys());
    if (paths.length === 0) return "";
    const hash = createHash("sha256");
    for (const path of paths) {
      const bytes = inputs.get(path);
      if (!bytes) throw new Error(`Missing keyed input: ${path}`);
      hash.update(createHash("sha256").update(bytes).digest());
    }
    return hash.digest("hex");
  });
}

for (const { id, saveName, condition, workflowCompatible } of [
  { id: "native-cargo-cache", saveName: "Save the refined native Cargo cache once per input revision", condition: "github.event_name == 'push' && github.ref == 'refs/heads/main' && steps.native-cargo-cache.outputs.cache-matched-key == ''", workflowCompatible: true },
  { id: "native-cache", saveName: "Save the native quality checkpoint", condition: "${{ !cancelled() && github.event_name == 'push' && github.ref == 'refs/heads/main' && steps.native-producers.outputs.native-ready == 'true' && steps.tls-artifact.outputs.tls-sha256 != '' && steps.native-cargo-cache.outputs.cache-matched-key == '' && steps.native-cache.outputs.cache-hit != 'true' }}", workflowCompatible: true },
]) {
  test(`${id} distinguishes tools builders and producers with its own guarded save`, () => {
    const contract = nativeCacheContract(id, saveName);
    expect(contract.primary).toBe(contract.save);
    expect(contract.restorePath).toBe(contract.savePath);
    expect(contract.condition).toBe(condition);
    const inputs = nativeCacheInputs(contract.primary);
    const saved = expandNativeKey(contract.save, inputs);
    for (const path of ["scripts/build-bun-tools.sh", "scripts/build-bun-browser.sh", ".github/workflows/ci.yml"]) {
      assertProducerMutation(contract, inputs, saved, path, path.endsWith(".sh") || workflowCompatible);
    }
  });
}

function assertProducerMutation(contract: ReturnType<typeof nativeCacheContract>, inputs: ReadonlyMap<string, Buffer>, saved: string, path: string, compatible: boolean) {
  const source = readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
  const before = path.endsWith(".sh") ? source.replace(/(?:cargo|"\$GUEST_CARGO") build --locked/, match => match.replace(" --locked", "")) :
    source.replace('QUALITY_RUST_JOBS: "4"', 'QUALITY_RUST_JOBS: "2"');
  expect(before).not.toBe(source);
  const changed = new Map(inputs);
  changed.set(path, Buffer.from(before));
  const requested = expandNativeKey(contract.primary, changed);
  expect(requested).not.toBe(saved);
  expect(expandNativeKey(contract.save, changed)).toBe(requested);
  expect(saved.startsWith(expandNativeKey(contract.prefix, changed))).toBe(compatible);
}

test("program profile source refines native keys while retaining compatible targets", () => {
  const before = changedCacheFile("scripts/src/program-profile.ts", "profile-before");
  const after = changedCacheFile("scripts/src/program-profile.ts", "profile-after");
  for (const namespace of [nativeCargoNamespace, "native-v4"]) {
    const keys = nativeKeyTemplates(namespace);
    expect(fixtureCacheKey(keys.primary, before)).not.toBe(fixtureCacheKey(keys.primary, after));
    expect(fixtureCacheKey(keys.save, before)).not.toBe(fixtureCacheKey(keys.save, after));
    expect(fixtureCacheKey(keys.prefix, before)).toBe(fixtureCacheKey(keys.prefix, after));
  }
});

test("common-core preparation and release inputs refine native cache identity without discarding compatible Cargo work", () => {
  const contract = nativeCacheContract("native-cargo-cache", "Save the refined native Cargo cache once per input revision");
  const inputs = nativeCacheInputs(contract.primary);
  const saved = expandNativeKey(contract.save, inputs);
  for (const path of ["scripts/build-bun-core.sh", "scripts/guest-core-receipt.ts", "scripts/guest-source-manifest.ts", "scripts/waffle-release-inputs.json", "scripts/waffle-release-inputs.ts"]) {
    const changed = new Map(inputs);
    changed.set(path, Buffer.concat([readFileSync(new URL(`../${path}`, import.meta.url)), Buffer.from("\nchanged core input\n")]));
    const requested = expandNativeKey(contract.primary, changed);
    expect(requested).not.toBe(saved);
    expect(expandNativeKey(contract.save, changed)).toBe(requested);
    expect(saved.startsWith(expandNativeKey(contract.prefix, changed))).toBe(true);
  }
});

test("native v4 fallback still excludes incompatible environment and toolchain inputs", () => {
  const { primary, prefix } = nativeCacheContract("native-cache", "Save the native quality checkpoint");
  const inputs = nativeCacheInputs(primary);
  const saved = expandNativeKey(primary, inputs);
  for (const path of ["env.sh", ".cargo/config.toml", "rust-toolchain.toml", "scripts/ci-binaryen.ts"]) {
    const changed = new Map(inputs);
    changed.set(path, Buffer.concat([readFileSync(new URL(`../${path}`, import.meta.url)), Buffer.from("\nchanged input\n")]));
    expect(saved.startsWith(expandNativeKey(prefix, changed))).toBe(false);
  }
});

for (const namespace of [nativeCargoNamespace, "native-v4"]) {
  test(`${namespace} rejects actual Bun patch and native toolchain mutations`, () => {
    const keys = nativeKeyTemplates(namespace);
    const inputs = nativeCacheInputs(keys.primary);
    const patch = Array.from(inputs.keys()).find(path => path.startsWith("patches/bun/") && path.endsWith(".patch"));
    if (!patch) throw new Error("Missing native Bun patch input");
    const saved = expandNativeKey(keys.save, inputs);
    for (const path of [patch, ".cargo/config.toml", "rust-toolchain.toml", "jsc/wasi-jsc.cmake"]) {
      const changed = new Map(inputs);
      changed.set(path, Buffer.concat([readFileSync(new URL(`../${path}`, import.meta.url)), Buffer.from("\nnative compatibility mutation\n")]));
      expect(expandNativeKey(keys.primary, changed), path).not.toBe(saved);
      expect(expandNativeKey(keys.save, changed), path).toBe(expandNativeKey(keys.primary, changed));
      expect(saved.startsWith(expandNativeKey(keys.prefix, changed)), path).toBe(false);
    }
  });

  test(`${namespace} keeps shared-only libc patches out of ordinary native identities`, () => {
    const keys = nativeKeyTemplates(namespace);
    const inputs = nativeCacheInputs(keys.primary);
    const saved = expandNativeKey(keys.save, inputs);
    for (const path of ["patches/wasi-libc/group-grow.patch", "patches/wasi-libc/.gitattributes"]) {
      const changed = new Map(inputs);
      changed.set(path, Buffer.concat([readFileSync(new URL(`../${path}`, import.meta.url)), Buffer.from("\nshared-only mutation\n")]));
      expect(expandNativeKey(keys.primary, changed), path).toBe(saved);
      expect(expandNativeKey(keys.save, changed), path).toBe(saved);
      expect(saved.startsWith(expandNativeKey(keys.prefix, changed)), path).toBe(true);
    }
  });

  test(`${namespace} refines sysroot builder identity while receipt-compatible native work remains restorable`, () => {
    const keys = nativeKeyTemplates(namespace);
    const inputs = nativeCacheInputs(keys.primary);
    const saved = expandNativeKey(keys.save, inputs);
    const path = "scripts/build-wasi-sysroot.ts";
    const changed = new Map(inputs);
    changed.set(path, Buffer.concat([readFileSync(new URL(`../${path}`, import.meta.url)), Buffer.from("\n// shared-only builder mutation\n")]));
    const requested = expandNativeKey(keys.primary, changed);
    expect(requested).not.toBe(saved);
    expect(expandNativeKey(keys.save, changed)).toBe(requested);
    expect(saved.startsWith(expandNativeKey(keys.prefix, changed))).toBe(true);
  });
}

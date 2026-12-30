import { tmpdir } from "node:os";
import { expect } from "bun:test";
import { test } from "./hang-cap.ts";
import { chmod, copyFile, mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { prepareGuestBuildInputs, verifyGuestBuildReceipt, writeGuestBuildReceipt } from "../../scripts/guest-build-receipt.ts";
import { hash } from "../../scripts/guest-source-manifest.ts";
import { fixtureGit, receiptCli, withCliReceiptFixture, withReceiptFixture } from "./guest-receipt-fixture.ts";
import { expandedCiWorkflow } from "../../scripts/fixtures/ci-workflow";

const workflow = expandedCiWorkflow();

test("fixture Git failures preserve the command and subprocess result", async () => {
  const root = await mkdtemp(join(tmpdir(), "bun-wasm-fixture-git-error-"));
  try {
    let failure: unknown;
    try { fixtureGit(root, "not-a-fixture-command"); }
    catch (error) { failure = error; }
    if (!(failure instanceof Error)) throw new Error("Expected fixture Git failure", { cause: failure });
    expect(failure.cause).toMatchObject({ exitCode: 1 });
    expect(failure.cause).toHaveProperty("stdout");
    expect(failure.cause).toHaveProperty("stderr");
    expect(failure.message).toContain("status 1");
    expect(failure.message).toContain("not-a-fixture-command");
  } finally { await rm(root, { recursive: true, force: true }); }
});


function workflowField(value: unknown, key: string): unknown {
  if (typeof value !== "object" || value === null || !(key in value)) throw new Error(`Missing workflow field: ${key}`);
  return Reflect.get(value, key);
}

function yarrPathSetup(): string {
  const parsed: unknown = Bun.YAML.parse(workflow);
  const steps = workflowField(workflowField(workflowField(parsed, "jobs"), "guests"), "steps");
  if (!Array.isArray(steps)) throw new Error("Expected native workflow steps");
  const matches: unknown[] = steps.filter(step => typeof step === "object" && step !== null && "name" in step && step.name === "Configure private YARR build paths");
  expect(matches).toHaveLength(1);
  const run = workflowField(matches[0], "run");
  if (typeof run !== "string") throw new Error("Expected YARR path setup shell");
  return run;
}

test("native-only workflow paths give tools receipts the real WebKit and Yarr inputs", async () => {
  await withCliReceiptFixture(async fixture => {
    const runner = join(fixture.root, "private/runner");
    const prebuild = join(runner, "yarr/prebuild");
    await mkdir(dirname(prebuild), { recursive: true });
    await rename(join(fixture.root, "yarr-build"), prebuild);
    fixture.env.YARR_BUILD_DIR = join(runner, "unprovisioned-yarr");
    const missing = receiptCli(fixture, "inputs", "tools");
    expect(missing.exitCode).not.toBe(0);
    expect(missing.stderr.toString()).toContain(fixture.env.YARR_BUILD_DIR);
    fixture.env.RUNNER_TEMP = runner;
    fixture.env.GITHUB_ENV = join(runner, "github-env");
    await writeFile(fixture.env.GITHUB_ENV, "");
    const setup = Bun.spawnSync(["bash", "-euo", "pipefail", "-c", yarrPathSetup()], { cwd: fixture.root, env: fixture.env });
    expect(setup.exitCode).toBe(0);
    const environment = await readFile(fixture.env.GITHUB_ENV, "utf8");
    expect(environment).toContain(`YARR_BUILD_DIR=${prebuild}\n`);
    for (const line of environment.trim().split("\n")) {
      const separator = line.indexOf("=");
      expect(separator).toBeGreaterThan(0);
      fixture.env[line.slice(0, separator)] = line.slice(separator + 1);
    }
    expect(fixture.env.YARR_BUILD_DIR).toBe(prebuild);
    const inputs = receiptCli(fixture, "inputs", "tools");
    expect(inputs.stderr.toString()).toBe("");
    expect(inputs.exitCode).toBe(0);
    const snapshot = join(runner, "tools-inputs.json");
    await writeFile(snapshot, inputs.stdout);
    const artifact = join(fixture.root, "dist/bun-tools.wasm");
    await copyFile(fixture.artifact, artifact);
    const finished = receiptCli(fixture, "write", artifact, snapshot);
    expect(finished.stderr.toString()).toBe("");
    expect(finished.exitCode).toBe(0);
    const receipt: unknown = await Bun.file(`${artifact}.build.json`).json();
    verifyGuestBuildReceipt(await readFile(artifact), receipt);
    expect(receipt.sourceManifest.build).toBe("tools");
    const paths = receipt.sourceManifest.groups.find(group => group.name === "yarr-prebuild")?.files.map(file => file.path);
    const yarr = "build/yarr/JavaScriptCore/DerivedSources/yarr/YarrCanonicalizeUnicode.cpp";
    expect(paths).toEqual(expect.arrayContaining(["build/yarr/.bunwasm-inputs", "webkit/Source/JavaScriptCore/yarr/YarrPattern.cpp", "webkit/Source/JavaScriptCore/runtime/OptionsList.h", yarr]));
    await rm(join(prebuild, yarr));
    await rm(`${artifact}.build.json`);
    const partial = receiptCli(fixture, "inputs", "tools");
    expect(partial.exitCode).not.toBe(0);
    expect(partial.stderr.toString()).toContain(yarr);
    expect(receiptCli(fixture, "write", artifact, snapshot).exitCode).not.toBe(0);
    expect(await Bun.file(`${artifact}.build.json`).exists()).toBe(false);
  });
});

async function executable(path: string, source: string) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `#!/bin/sh\n${source}\n`);
  await chmod(path, 0o700);
}

test("hermetic receipt validator checks actual Wasm bytes without a native toolchain", async () => {
  await withCliReceiptFixture(async fixture => {
    const validator = join(fixture.root, "sdk/bin/wasm-tools");
    const validate = (path: string) => Bun.spawnSync([validator, "validate", path], { cwd: fixture.root, env: fixture.env });
    expect(validate(fixture.artifact).exitCode).toBe(0);
    const invalid = join(fixture.root, "private/invalid.wasm");
    await writeFile(invalid, new Uint8Array([0, 97, 115, 109, 0]));
    const rejected = validate(invalid);
    expect(rejected.exitCode).toBe(1);
    expect(rejected.stderr.toString()).toContain("Invalid fixture Wasm");
  });
});

async function snapshot(fixture: Parameters<typeof receiptCli>[0]) {
  const started = receiptCli(fixture, "inputs", "browser");
  expect(started.stderr.toString()).toBe("");
  expect(started.exitCode).toBe(0);
  const path = join(fixture.root, "dist/inputs.json");
  await writeFile(path, started.stdout);
  return path;
}

for (const path of ["decrepit/cfb/cfb.cc", "decrepit/blowfish/blowfish.cc", "decrepit/macros.h", "ssl/handshake.cc"]) test(`producer inventory rejects compiled BoringSSL drift: ${path}`, async () => {
  await withCliReceiptFixture(async fixture => {
    await writeFile(join(fixture.root, "vendor/boringssl", path), "original compiled input\n");
    const inputs = await snapshot(fixture);
    await writeFile(join(fixture.root, "vendor/boringssl", path), "changed compiled source\n");
    const finished = receiptCli(fixture, "write", fixture.artifact, inputs);
    expect(finished.exitCode).not.toBe(0);
    expect(finished.stderr.toString()).toContain("changed during the build");
    expect(await Bun.file(`${fixture.artifact}.build.json`).exists()).toBe(false);
  });
});

for (const override of ["", "private/runtime-override"]) test(`qualified CLI refuses selected runtime override ${JSON.stringify(override)}`, async () => {
  await withCliReceiptFixture(async fixture => {
    fixture.env.BUNWASM_JS_OVERRIDE_DIR = override;
    const started = receiptCli(fixture, "inputs", "browser");
    expect(started.exitCode).not.toBe(0);
    expect(started.stderr.toString()).toContain("BUNWASM_JS_OVERRIDE_DIR");
  });
});

test("runtime override selected after snapshot cannot get a receipt", async () => {
  await withCliReceiptFixture(async fixture => {
    const inputs = await snapshot(fixture);
    fixture.env.BUNWASM_JS_OVERRIDE_DIR = "private/runtime-override";
    expect(receiptCli(fixture, "write", fixture.artifact, inputs).exitCode).not.toBe(0);
    expect(await Bun.file(`${fixture.artifact}.build.json`).exists()).toBe(false);
  });
});

for (const flag of ["--assume-unchanged", "--skip-worktree"]) for (const path of ["src/input.rs", "Cargo.toml", "Cargo.lock"]) test(`imported Bun ${path} cannot hide changes behind ${flag}`, async () => {
  await withReceiptFixture(async options => {
    const vendor = join(options.repository, "vendor/bun");
    fixtureGit(vendor, "update-index", flag, path);
    await writeFile(join(vendor, path), "hidden dirty input\n");
    const indexBefore = hash(await readFile(join(vendor, ".git/index")));
    const flagsBefore = fixtureGit(vendor, "ls-files", "-v");
    expect(fixtureGit(vendor, "status", "--porcelain")).toBe("");
    await expect(prepareGuestBuildInputs(options)).rejects.toThrow("differs from committed source");
    expect(hash(await readFile(join(vendor, ".git/index")))).toBe(indexBefore);
    expect(fixtureGit(vendor, "ls-files", "-v")).toBe(flagsBefore);
    expect(await readFile(join(vendor, path), "utf8")).toBe("hidden dirty input\n");
  });
});

test("hidden imported source drift after snapshot is refused", async () => {
  await withReceiptFixture(async (options, artifact) => {
    const inputs = await prepareGuestBuildInputs(options);
    const vendor = join(options.repository, "vendor/bun");
    fixtureGit(vendor, "update-index", "--assume-unchanged", "src/input.rs");
    await writeFile(join(vendor, "src/input.rs"), "hidden during build\n");
    await expect(writeGuestBuildReceipt(options, artifact, inputs)).rejects.toThrow("differs from committed source");
  });
});

test("CLI resolves the selected Node dispatcher and Rust linker to consumed executables", async () => {
  await withCliReceiptFixture(async fixture => {
    const inputs = JSON.parse(await readFile(await snapshot(fixture), "utf8"));
    expect(inputs.sourceManifest.tools).toContainEqual({ name: "node", path: fixture.node, sha256: hash(await readFile(fixture.node)), version: "fixture node 1" });
    expect(inputs.sourceManifest.tools).toContainEqual({ name: "rust-lld", path: fixture.linker, sha256: hash(await readFile(fixture.linker)), version: "fixture rust-lld 1" });
    expect(inputs.sourceManifest.tools.find((tool: { name: string }) => tool.name === "rustc").path).toBe(fixture.rustc);
  });
});

for (const tool of ["node", "linker", "rustc"] as const) test(`CLI rejects actual ${tool} byte drift behind same-version probes`, async () => {
  await withCliReceiptFixture(async fixture => {
    const inputs = await snapshot(fixture);
    await writeFile(fixture[tool], (await readFile(fixture[tool], "utf8")) + "# changed actual executable\n");
    expect(receiptCli(fixture, "write", fixture.artifact, inputs).exitCode).not.toBe(0);
    expect(await Bun.file(`${fixture.artifact}.build.json`).exists()).toBe(false);
  });
});

test("CLI refuses an unresolved explicit forwarding compiler", async () => {
  await withCliReceiptFixture(async fixture => {
    const shim = join(fixture.root, "private/rustc-shim");
    await executable(shim, `exec ${JSON.stringify(fixture.rustc)} "$@"`);
    fixture.env.RUSTC = shim;
    const started = receiptCli(fixture, "inputs", "browser");
    expect(started.exitCode).not.toBe(0);
    expect(started.stderr.toString()).toContain("RUSTC");
  });
});

test("producer environment pins the inventoried compiler, cargo, Node and linker", async () => {
  await withCliReceiptFixture(async fixture => {
    const selected = receiptCli(fixture, "environment");
    expect(selected.exitCode).toBe(0);
    const probe = Bun.spawnSync(["bash", "-eu", "-c", `${selected.stdout}\nprintf '%s\\n' "$RUSTC" "$GUEST_CARGO" "$CARGO_TARGET_WASM32_WASIP1_LINKER"; command -v node`], { env: fixture.env, cwd: fixture.root });
    expect(probe.exitCode).toBe(0);
    expect(probe.stdout.toString().trim().split("\n")).toEqual([fixture.rustc, join(fixture.root, "fake-tool"), fixture.linker, fixture.node]);
  });
});

for (const name of ["RUSTC_WRAPPER", "RUSTC_WORKSPACE_WRAPPER", "CARGO_TARGET_WASM32_WASIP1_LINKER", "RUSTFLAGS", "CARGO_ENCODED_RUSTFLAGS", "CARGO_TARGET_WASM32_WASIP1_RUSTFLAGS"]) test(`qualified CLI refuses unsupported compiler selection via ${name}`, async () => {
  await withCliReceiptFixture(async fixture => {
    fixture.env[name] = name.includes("FLAGS") ? "-C linker=/unresolved/linker" : fixture.node;
    const started = receiptCli(fixture, "inputs", "browser");
    expect(started.exitCode).not.toBe(0);
    expect(started.stderr.toString()).toContain(name);
  });
});

test("explicit active compiler is accepted and a Node dispatcher retarget is detected", async () => {
  await withCliReceiptFixture(async fixture => {
    fixture.env.RUSTC = fixture.rustc;
    const inputs = await snapshot(fixture);
    const alternate = join(fixture.root, "private/alternate/bin/node");
    await executable(alternate, `if [ "$1" = "-p" ]; then echo ${JSON.stringify(alternate)}; else echo 'fixture node 1'; fi`);
    await executable(join(fixture.root, "sdk/bin/node"), `exec ${JSON.stringify(alternate)} "$@"`);
    expect(receiptCli(fixture, "write", fixture.artifact, inputs).exitCode).not.toBe(0);
  });
});

async function browserProducerFixture(fixture: Parameters<typeof receiptCli>[0]) {
  const root = fixture.root;
  await copyFile(new URL("../../scripts/build-bun-browser.sh", import.meta.url), join(root, "scripts/build-bun-browser.sh"));
  await writeFile(join(root, "scripts/build-wasi-sysroot.ts"), "export {};\n");
  await executable(join(root, "scripts/sync-crypto.sh"), "exit 0");
  await writeFile(join(root, "scripts/prepare-guest.ts"), "export {};\n");
  await writeFile(join(root, "env.sh"), `export TMPDIR=${JSON.stringify(join(root, "private"))}\nguest_optimize=(-O2 -g)\nguest_output=${JSON.stringify(join(root, "dist"))}\n`);
  fixtureGit(root, "add", "scripts", "env.sh");
  fixtureGit(root, "commit", "-m", "synthetic browser producer, no compiler invocation");
  const raw = join(root, "private/target/wasm32-wasip1/release/bun.wasm");
  await executable(join(root, "fake-tool"), `
if [ "$1" = build ]; then
  printf '%s\\n' "$RUSTC" "$CARGO_TARGET_WASM32_WASIP1_LINKER" "$(command -v node)" > ${JSON.stringify(join(root, "dist/producer.txt"))}
  mkdir -p ${JSON.stringify(dirname(raw))}
  printf '\\000asm\\001\\000\\000\\000' > ${JSON.stringify(raw)}
  exit 0
fi
if [ "$1" = -O2 ]; then
  while [ "$1" != -o ]; do shift; done
  cp ${JSON.stringify(raw)} "$2"
  exit 0
fi
echo 'fixture tool 1'
`);
  fixture.env.BROWSER_CARGO_TARGET_DIR = join(root, "private/target");
  return Bun.spawnSync(["bash", join(root, "scripts/build-bun-browser.sh")], { env: fixture.env, cwd: root });
}

test("actual browser entry point uses pinned tools for a fixture-only artifact producer", async () => {
  await withCliReceiptFixture(async fixture => {
    const finished = await browserProducerFixture(fixture);
    expect(finished.stderr.toString()).toBe("");
    expect(finished.exitCode).toBe(0);
    expect((await readFile(join(fixture.root, "dist/producer.txt"), "utf8")).trim().split("\n")).toEqual([fixture.rustc, fixture.linker, fixture.node]);
    expect(await Bun.file(`${fixture.artifact}.build.json`).exists()).toBe(true);
  });
});

test("actual browser entry point stops before a fixture producer on an unresolved compiler", async () => {
  await withCliReceiptFixture(async fixture => {
    fixture.env.RUSTC = fixture.node;
    const finished = await browserProducerFixture(fixture);
    expect(finished.exitCode).not.toBe(0);
    expect(finished.stderr.toString()).toContain("RUSTC");
    expect(await Bun.file(join(fixture.root, "dist/producer.txt")).exists()).toBe(false);
    expect(await Bun.file(`${fixture.artifact}.build.json`).exists()).toBe(false);
  });
});


async function copyEnvironment(root: string) {
  await copyFile(new URL("../../env.sh", import.meta.url), join(root, "env.sh"));
  await copyFile(new URL("../../scripts/waffle-release-inputs.json", import.meta.url), join(root, "scripts/waffle-release-inputs.json"));
}

for (const useRunner of [false, true]) test(`transpiler example scratch uses ${useRunner ? "RUNNER_TEMP" : "TMPDIR"} and cleans up before compilation failure`, async () => {
  await withReceiptFixture(async options => {
    const root = options.repository;
    const runner = join(root, "private/runner");
    const temporary = join(root, "private/tmp");
    const cargoHome = join(root, "private/cargo");
    const bin = join(cargoHome, "bin");
    const trace = join(root, "private/allocation");
    await Promise.all([runner, temporary, bin].map(path => mkdir(path, { recursive: true })));
    await copyEnvironment(root);
    await copyFile(new URL("../../scripts/test-transpiler-example.sh", import.meta.url), join(root, "scripts/test-transpiler-example.sh"));
    await writeFile(join(root, "scripts/build-wasi-sysroot.ts"), "export {};\n");
    await writeFile(join(bin, "cargo"), '#!/usr/bin/env bash\nprintf "stopped before compilation\\n"\nexit 42\n', { mode: 0o755 });
    await writeFile(join(bin, "mktemp"), '#!/usr/bin/env bash\nset -eu\nallocated=$("$REAL_MKTEMP" "$@")\nprintf "%s" "$allocated" > "$ALLOCATION_TRACE"\nprintf "%s\\n" "$allocated"\n', { mode: 0o755 });
    await writeFile(join(bin, "wasmtime"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    const realMktemp = Bun.which("mktemp");
    if (!realMktemp) throw new Error("mktemp is required for the portable allocation control");
    const result = Bun.spawnSync(["bash", "scripts/test-transpiler-example.sh"], { cwd: root, env: {
      ...process.env, CARGO_HOME: cargoHome, TMPDIR: temporary, RUNNER_TEMP: useRunner ? runner : "", REAL_MKTEMP: realMktemp, ALLOCATION_TRACE: trace,
    }, timeout: 10_000 });
    expect(result.stderr.toString()).toBe("");
    expect(result.stdout.toString()).toContain("stopped before compilation");
    expect(result.exitCode).toBe(42);
    const allocation = await readFile(trace, "utf8");
    const selected = useRunner ? runner : temporary;
    expect(dirname(allocation)).toBe(selected);
    expect(await readdir(selected)).toEqual([]);
  });
});


for (const missing of ["wasmtime", "node"]) test(`transpiler example rejects missing ${missing} before sysroot setup or compilation`, async () => {
  await withReceiptFixture(async options => {
    const root = options.repository;
    const bin = join(root, "private/cargo/bin");
    const setupTrace = join(root, "private/sysroot-called");
    const compileTrace = join(root, "private/compiler-called");
    await mkdir(bin, { recursive: true });
    await copyEnvironment(root);
    await copyFile(new URL("../../scripts/test-transpiler-example.sh", import.meta.url), join(root, "scripts/test-transpiler-example.sh"));
    await writeFile(join(root, "scripts/build-wasi-sysroot.ts"), 'await Bun.write(process.env.SETUP_TRACE!, "called");\n');
    await writeFile(join(bin, "cargo"), '#!/bin/sh\nprintf called > "$COMPILE_TRACE"\nexit 42\n', { mode: 0o755 });
    for (const name of ["bun", "dirname", "mktemp", "diff", "rm", "node"]) {
      if (name === missing) continue;
      const command = Bun.which(name);
      if (!command) throw new Error(`Required fixture tool ${name} is missing`);
      await symlink(command, join(bin, name));
    }
    if (missing !== "wasmtime") await writeFile(join(bin, "wasmtime"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    const result = Bun.spawnSync(["/bin/bash", "scripts/test-transpiler-example.sh"], { cwd: root, env: {
      ...process.env, PATH: bin, CARGO_HOME: dirname(bin), WASM_TOOLS: join(root, "private/no-tools"), WASI_SDK_PATH: join(root, "private/no-sdk"), SETUP_TRACE: setupTrace, COMPILE_TRACE: compileTrace,
    }, timeout: 10_000 });
    expect(result.exitCode).toBe(127);
    expect(result.stderr.toString()).toContain(`transpiler example requires '${missing}' on PATH`);
    expect(await Bun.file(setupTrace).exists()).toBe(false);
    expect(await Bun.file(compileTrace).exists()).toBe(false);
  });
});

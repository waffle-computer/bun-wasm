import { expect, setDefaultTimeout, test } from "bun:test";
import { createRuntime as scopedRuntime } from "@waffle-os/runtime";
import { createRuntime as aliasedRuntime } from "waffle";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { stageReleasePackages, verifyStagedResolutions } from "./ci-stage-release-packages";
import release from "./waffle-release-inputs.json";
import { waffleRuntimeName } from "./waffle-release-inputs";

// Tests here start real processes or browsers. The limit only catches a hang.
setDefaultTimeout(120_000);

interface OwnedCommand {
  exited: Promise<number>;
  kill(signal?: NodeJS.Signals): void;
}

const commands = new Set<OwnedCommand>();
const scratches = new Set<string>();
const commandTimeoutSeconds = 120;
const commandTimeout = commandTimeoutSeconds * 1000;
const timeoutWrapper = join(import.meta.dir, "run-with-timeout.mts");
function track<T extends OwnedCommand>(child: T): T {
  commands.add(child);
  void child.exited.finally(() => commands.delete(child));
  return child;
}

async function run(command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv = {}): Promise<string> {
  const child = track(Bun.spawn(["node", timeoutWrapper, String(commandTimeoutSeconds), command].concat(args), {
    cwd,
    env: { ...process.env, ...env },
    stdout: "pipe",
    stderr: "pipe",
    timeout: commandTimeout + 10_000,
    killSignal: "SIGKILL",
  }));
  try {
    const [code, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    if (code !== 0) throw new Error(`${command} exited with code ${code}:\n${stderr}`);
    return stdout;
  } finally {
    child.kill();
  }
}

let cleanupPromise: Promise<void> | undefined;
function cleanup(): Promise<void> {
  return cleanupPromise ??= (async () => {
    for (const child of commands) child.kill("SIGTERM");
    await Promise.all(Array.from(commands, child => child.exited));
    for (const scratch of scratches) rmSync(scratch, { recursive: true, force: true });
  })();
}
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.once(signal, () => { void cleanup().finally(() => process.exit(1)); });

test("both names of the runtime lead to one package", () => {
  expect(scopedRuntime).toBe(aliasedRuntime);
});

test("a clean consumer installs prepared Waffle Node exports without lifecycle scripts", async () => {
  const root = resolve(import.meta.dir, "..");
  const source = join(root, "web");
  const scratch = mkdtempSync(join(process.env.TMPDIR ?? (existsSync("/work/tmp") ? "/work/tmp" : tmpdir()), "bun-wasm-waffle-install-"));
  scratches.add(scratch);
  const cache = join(scratch, "empty-cache");
  const global = join(scratch, "global");
  const config = join(scratch, "config");
  const consumer = join(scratch, "consumer");
  try {
    mkdirSync(cache, { recursive: true });
    mkdirSync(global, { recursive: true });
    mkdirSync(config, { recursive: true });
    mkdirSync(consumer, { recursive: true });
    for (const file of ["package.json", "bun.lock", "bunfig.toml"]) writeFileSync(join(consumer, file), readFileSync(join(source, file)));
    if (process.env.CI_RELEASE_CACHE) {
      const locations = await stageReleasePackages(source, consumer);
      verifyStagedResolutions(readFileSync(join(source, "bun.lock"), "utf8"), readFileSync(join(consumer, "bun.lock"), "utf8"), locations);
    }
    expect(readdirSync(cache)).toEqual([]);
    expect(existsSync(join(consumer, "node_modules"))).toBe(false);
    await run("bun", ["install", "--frozen-lockfile", "--ignore-scripts"], consumer, {
      BUN_INSTALL_CACHE_DIR: cache,
      BUN_INSTALL_GLOBAL_DIR: global,
      BUN_CONFIG_DIR: config,
    });
    const metadata = JSON.parse(readFileSync(join(consumer, "node_modules/waffle/package.json"), "utf8")) as {
      name: string;
      version: string;
      waffleHostInterface: number;
      exports: Record<string, { node?: string }>;
    };
    expect(metadata.name).toBe(waffleRuntimeName);
    expect(metadata.version).toBe(release.version);
    expect(metadata.waffleHostInterface).toBe(release.hostInterface);
    const publishedFiles = { ...release.files, "package.json": release.packageManifestSha256 };
    for (const [path, sha256] of Object.entries(publishedFiles)) {
      const bytes = readFileSync(join(consumer, "node_modules/waffle", path));
      expect(new Bun.CryptoHasher("sha256").update(bytes).digest("hex")).toBe(sha256);
    }
    const nodeEntries = Object.entries(metadata.exports).filter(([, target]) => target.node !== undefined);
    for (const [, target] of nodeEntries) expect(existsSync(join(consumer, "node_modules/waffle", target.node!))).toBe(true);
    const specifiers = nodeEntries.map(([key]) => key === "." ? metadata.name : `${metadata.name}${key.slice(1)}`);
    const browserOnlySpecifiers = Object.entries(metadata.exports)
      .filter(([, target]) => target.node === undefined)
      .map(([key]) => `${metadata.name}${key.slice(1)}`);
    expect(browserOnlySpecifiers.length).toBeGreaterThan(0);
    const script = `
      import assert from "node:assert/strict";
      import { realpathSync } from "node:fs";
      const runtime = realpathSync("node_modules/waffle/package.json");
      assert.equal(realpathSync("node_modules/@waffle-os/runtime/package.json"), runtime);
      const alias = await import("waffle");
      const scoped = await import("@waffle-os/runtime");
      assert.equal(alias.createRuntime, scoped.createRuntime);
      for (const specifier of ${JSON.stringify(specifiers)}) await import(specifier);
      for (const specifier of ${JSON.stringify(browserOnlySpecifiers)}) {
        await assert.rejects(import(specifier), { code: "ERR_PACKAGE_PATH_NOT_EXPORTED" });
      }
      // (module (import "wasi_snapshot_preview1" "proc_exit" (func (param i32)))
      //   (memory (export "memory") 1) (func (export "_start") i32.const 7 call 0))
      const source = Buffer.from("AGFzbQEAAAABCAJgAX8AYAAAAiQBFndhc2lfc25hcHNob3RfcHJldmlldzEJcHJvY19leGl0AAADAgEBBQMBAAEHEwIGbWVtb3J5AgAGX3N0YXJ0AAEKCAEGAEEHEAAL", "base64");
      assert.throws(() => new WebAssembly.Instance(new WebAssembly.Module(source), { wasi_snapshot_preview1: {} }), WebAssembly.LinkError);
      const system = scoped.createRuntime();
      try {
        await system.programs.ready;
        const { installPrograms } = await import("@waffle-os/runtime/programs");
        await installPrograms(system, [{ name: "probe", programs: [{ path: "/probe", source: async () => source }] }]);
        const { exit } = await system.run("/probe");
        assert.equal(exit.kind, "exited");
        assert.equal(exit.code, 7);
      } finally {
        await system.dispose();
      }
    `;
    await run("node", ["--input-type=module", "--eval", script], consumer);
    expect(existsSync(join(root, "runtime"))).toBe(false);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
    scratches.delete(scratch);
  }
}, 270_000);

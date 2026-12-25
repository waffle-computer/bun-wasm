import { quickjsPair } from "./quickjs-plan-fixture";
import { expect, test } from "bun:test";
import { mkdir, rm, symlink } from "node:fs/promises";
import { join } from "node:path";
import { verifyGuestBuildReceipt } from "../../scripts/guest-build-receipt.ts";
import { hash } from "../../scripts/guest-source-manifest.ts";
import { fixtureReceipt, receiptCli, wasm, withCliReceiptFixture } from "./guest-receipt-fixture.ts";

async function withoutOptimizer(fixture: Parameters<typeof receiptCli>[0]) {
  const bin = join(fixture.root, "private/prerequisite-bin");
  await mkdir(bin);
  for (const name of ["git", "bash", "dirname", "mktemp", "rm"]) {
    const path = Bun.which(name);
    if (!path) throw new Error(`Missing test prerequisite: ${name}`);
    await symlink(path, join(bin, name));
  }
  await rm(join(fixture.root, "sdk/bin/wasm-opt"));
  fixture.env.PATH = `${fixture.root}/sdk/bin:${bin}`;
  expect(Bun.spawnSync(["/bin/sh", "-c", "command -v wasm-opt"], { env: fixture.env }).exitCode).not.toBe(0);
}

for (const build of ["browser", "jsc", "tools"] as const) test(`${build} needs the optimizer, and its receipt names it`, async () => {
  await withCliReceiptFixture(async fixture => {
    await withoutOptimizer(fixture);
    const started = receiptCli(fixture, "inputs", build);
    expect(started.exitCode).not.toBe(0);
    expect(started.stderr.toString()).toContain("Missing guest tool: wasm-opt");
    expect(await Bun.file(`${fixture.artifact}.build.json`).exists()).toBe(false);
  });
  const bytes = build === "jsc" ? quickjsPair("jsc").core : wasm;
  const receipt = fixtureReceipt(bytes, build);
  verifyGuestBuildReceipt(bytes, receipt);
  const sourceManifest = { ...receipt.sourceManifest, tools: receipt.sourceManifest.tools.filter(tool => tool.name !== "wasm-opt") };
  const missingOptimizer = { ...receipt, sourceManifest, sourceManifestSha256: hash(JSON.stringify(sourceManifest)) };
  expect(() => verifyGuestBuildReceipt(bytes, missingOptimizer)).toThrow("Missing guest optimizer identity");
});

for (const build of ["quickjs", "quickjs-minimal"] as const) test(`${build} needs the optimizer of the common core`, async () => {
  await withCliReceiptFixture(async fixture => {
    const available = receiptCli(fixture, "inputs", build);
    expect(available.stderr.toString()).toBe("");
    expect(available.exitCode).toBe(0);
    expect(JSON.parse(available.stdout.toString()).sourceManifest.tools.some((tool: { name: string }) => tool.name === "wasm-opt")).toBe(true);
    await withoutOptimizer(fixture);
    const absent = receiptCli(fixture, "inputs", build);
    expect(absent.exitCode).not.toBe(0);
    expect(absent.stderr.toString()).toContain("Missing guest tool: wasm-opt");
  });
});

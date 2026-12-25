import { expandedCiWorkflow } from "./fixtures/ci-jsc-workflow";
import { expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fixtureReceipt, wasm } from "../tests/package/guest-receipt-fixture.ts";
import { appendCustomSection } from "./engine-kind.ts";
import { exportBrowserProgram, verifyBrowserProgram } from "./ci-browser-program.ts";
import { needsPrograms } from "./ci-changes.ts";
import { record } from "./guest-core-receipt.ts";
import { hash } from "./guest-source-manifest.ts";
import { discoverChecks } from "./test-checks.ts";
import { writeProgramDelivery } from "./ci-program-delivery.ts";
import { writeBrowserDeliveryFixture } from "./fixtures/ordinary-web-delivery.ts";
import { preparedFixture } from "../tests/package/prepared-fixture.ts";

async function fixture(action: (directory: string, source: { head: string; tree: string }) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), "bun-wasm-browser-program-"));
  try {
    await writeBrowserDeliveryFixture(directory);
    await action(directory, fixtureReceipt(wasm, "browser").sourceManifest.source);
  } finally { await rm(directory, { recursive: true, force: true }); }
}

test("exports Bun, its package manager and its tools with unmodified bytes and receipts", async () => {
  await fixture(async (directory, source) => {
    const output = join(directory, "export");
    await exportBrowserProgram(directory, output, source);
    const result = await verifyBrowserProgram(output, source);
    for (const file of result.files) expect(file.bytes).toEqual(await Bun.file(join(directory, file.name)).bytes());
    expect((await readdir(output)).toSorted()).toEqual(result.files.map(file => file.name).concat(["delivery.json", "source.txt"]).toSorted());
    expect(await Bun.file(join(output, "delivery.json")).json()).toEqual(result.delivery);
    expect(result.delivery.programs.map(program => program.build)).toEqual(["browser", "tools", "pm"]);
    expect(await Bun.file(join(output, "source.txt")).text()).toBe(`${source.head}\n${source.tree}\n`);
    await expect(exportBrowserProgram(directory, output, source)).rejects.toThrow();
    expect(await Bun.file(join(output, "delivery.json")).json()).toEqual(result.delivery);
  });
});

for (const defect of ["another recipe", "browser bytes", "tools bytes", "missing tools receipt", "tools source", "patched Bun", "optimizer",
  "missing preparation", "preparation of other bytes"] as const) {
  test(`rejects ${defect} before creating delivery output`, async () => {
    await fixture(async (directory, source) => {
      await damage(directory, defect);
      await expect(exportBrowserProgram(directory, join(directory, "export"), source)).rejects.toThrow();
      expect(await readdir(directory)).not.toContain("export");
    });
  });
}

async function damage(directory: string, defect: string) {
  if (defect === "another recipe") return void await Bun.write(join(directory, "bun-browser.wasm.build.json"), JSON.stringify(fixtureReceipt(wasm, "tools")));
  if (defect === "missing tools receipt") return rm(join(directory, "bun-tools.wasm.build.json"));
  if (defect === "missing preparation") return rm(join(directory, "bun-pm.prepared.json"));
  if (defect === "preparation of other bytes") return void await Bun.write(join(directory, "bun-pm.prepared.json"), JSON.stringify(preparedFixture(new Uint8Array([1]))));
  if (defect.endsWith("bytes")) return void await Bun.write(join(directory, defect === "browser bytes" ? "bun-browser.wasm" : "bun-tools.wasm"), appendCustomSection(wasm, "changed", new Uint8Array([1])));
  const receipt = fixtureReceipt(wasm, defect === "optimizer" ? "browser" : "tools");
  if (defect === "patched Bun") return void await Bun.write(join(directory, "bun-tools.wasm.build.json"), JSON.stringify({ ...receipt, bunHead: "9".repeat(40) }));
  const sourceManifest = { ...receipt.sourceManifest, source: defect === "tools source" ? { head: "1".repeat(40), tree: "2".repeat(40) } : receipt.sourceManifest.source,
    tools: defect === "optimizer" ? receipt.sourceManifest.tools.filter(tool => tool.name !== "wasm-opt") : receipt.sourceManifest.tools };
  await Bun.write(join(directory, defect === "optimizer" ? "bun-browser.wasm.build.json" : "bun-tools.wasm.build.json"), JSON.stringify({ ...receipt, sourceManifest, sourceManifestSha256: hash(JSON.stringify(sourceManifest)) }));
}

test("a failed delivery write removes its own partial output", async () => {
  await fixture(async (directory, source) => {
    const output = join(directory, "partial");
    await expect(writeProgramDelivery(output, [{ name: "source.txt/child", bytes: wasm }], { source })).rejects.toThrow();
    expect(await readdir(directory)).not.toContain("partial");
  });
});

function workflowSteps(value: unknown) {
  if (!record(value) || !Array.isArray(value.steps)) throw new Error("Expected workflow steps");
  return value.steps.map(step => {
    if (!record(step)) throw new Error("Expected workflow step");
    return step;
  });
}

test("one job builds Bun's programs, and the pages of every browser run those bytes", async () => {
  const workflow = Bun.YAML.parse(expandedCiWorkflow());
  if (!record(workflow) || !record(workflow.jobs)) throw new Error("Expected workflow jobs");
  const steps = workflowSteps(workflow.jobs.guests);
  const pages = workflow.jobs.fixtures;
  if (!record(pages) || !record(pages.strategy)) throw new Error("Expected the job of the pages");
  const build = steps.findIndex(step => step.name === "Build Bun, its package manager and its tools");
  const exported = steps.findIndex(step => step.name === "Verify and export the programs with their receipts");
  const uploaded = steps.findIndex(step => record(step.with) && step.with.name === "browser-program");
  for (const part of ["browser", "pm", "tools"]) expect(steps[build]?.run).toContain(`bash scripts/build-bun-${part}.sh`);
  expect(steps[exported]?.run).toBe('source env.sh\nbun scripts/ci-browser-program.ts export "$RUNNER_TEMP/browser-program"\n');
  expect(steps[uploaded]).toEqual({ uses: "actions/upload-artifact@v4", "timeout-minutes": 5, with: { name: "browser-program", path: "${{ runner.temp }}/browser-program/", "if-no-files-found": "error", "retention-days": "${{ github.event_name == 'push' && 30 || 1 }}" } });
  expect([build, exported, uploaded]).toEqual([build, exported, uploaded].toSorted((a, b) => a - b));

  expect(pages.needs).toEqual(["selection", "guests"]);
  expect(pages.strategy.matrix).toEqual({ browser: ["chromium", "firefox", "webkit"] });
  const consumers = workflowSteps(pages);
  const verified = consumers.findIndex(step => String(step.run).includes("bun scripts/ci-browser-program.ts verify dist/guests"));
  const ran = consumers.findIndex(step => String(step.run).startsWith("bun tests/browser/run.ts --browser ${{ matrix.browser }}"));
  expect(verified).toBeGreaterThan(consumers.findIndex(step => record(step.with) && step.with.name === "browser-program"));
  expect(ran).toBeGreaterThan(verified);
  expect(consumers[ran]?.run).toContain("--guests dist/guests");

  const recipe = await Bun.file(new URL("./build-bun-browser.sh", import.meta.url)).text();
  expect(recipe).toContain('guest-build-receipt.ts" inputs browser');
  expect(recipe).toContain('"$GUEST_CARGO" build --locked');
  expect(recipe).toContain("--features engine-host,bun-transpiler,bun-build");
  expect(recipe).toContain('wasm-opt "${guest_optimize[@]}"');
  expect(recipe).toContain('guest-build-receipt.ts" write "$root/dist/bun-browser.wasm"');
  for (const path of ["scripts/build-bun-browser.sh", "scripts/ci-browser-program.ts", "scripts/ci-program-delivery.ts"]) expect(needsPrograms([path])).toBe(true);
  expect(discoverChecks().filter(check => check.path === "scripts/ci-browser-program.test.ts")).toEqual([{ owner: "quality", path: "scripts/ci-browser-program.test.ts", localRuntime: false, batch: "default" }]);
});

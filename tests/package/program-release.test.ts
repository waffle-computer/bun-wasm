import { expect, test } from "bun:test";
import { mkdtemp, readdir, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exportBrowserProgram } from "../../scripts/ci-browser-program.ts";
import { expectedFixtureJobs, PROGRAM_JOBS } from "../../scripts/ci-result.ts";
import { appendCustomSection } from "../../scripts/engine-kind.ts";
import { deliveryFixtureSource, writeBrowserDeliveryFixture } from "../../scripts/fixtures/ordinary-web-delivery.ts";
import { ARTIFACT, takeRelease, type CiRun, type CiRuns } from "../../scripts/program-release.ts";
import { wasm } from "./guest-receipt-fixture.ts";

const { head: commit, tree } = deliveryFixtureSource;
const jobs = ["CI selection", "Source quality"].concat(PROGRAM_JOBS, expectedFixtureJobs).map(name => ({ name, status: "completed", conclusion: "success" }));
const green: CiRun = { workflow: ".github/workflows/ci.yml", event: "push", branch: "main", status: "completed", conclusion: "success", commit, tree, jobs };

interface Setting { readonly run?: Partial<CiRun>; readonly before?: Readonly<Record<string, Partial<CiRun>>>; readonly onMain?: boolean; change?(directory: string): Promise<unknown> }
/** Answers the folder's files after the release was taken from it. */
async function take({ run, before = {}, onMain = true, change }: Setting = {}): Promise<{ names: string[]; asked: string[]; downloads: number }> {
  const scratch = await mkdtemp(join(tmpdir(), "bun-wasm-release-"));
  const asked: string[] = [];
  let downloads = 0;
  const runs: CiRuns = {
    read: async id => ({ ...green, ...(id === "123" ? run : before[id]) }),
    before: async () => Object.keys(before).toReversed(),
    async isOnMain(sha) { asked.push(sha); return onMain; },
    async download(id, artifact, directory) {
      expect([id, artifact]).toEqual(["123", ARTIFACT]);
      downloads++;
      const built = join(scratch, "built");
      await writeBrowserDeliveryFixture(built);
      await exportBrowserProgram(built, join(scratch, "exported"), deliveryFixtureSource);
      await rename(join(scratch, "exported"), directory);
      await change?.(directory);
    },
  };
  try {
    const directory = join(scratch, "run");
    const refusal = await takeRelease(runs, "123", directory).then(() => undefined, (error: unknown) => error);
    if (refusal !== undefined) throw Object.assign(refusal as Error, { downloads });
    return { names: await readdir(directory), asked, downloads };
  } finally {
    await rm(scratch, { recursive: true });
  }
}

test("takes the files of a full run on main", async () => {
  const { names, asked, downloads } = await take();
  expect(names).toContain("bun-browser.wasm");
  expect(asked).toEqual([commit]);
  expect(downloads).toBe(1);
});

const without = (name: string) => jobs.filter(job => job.name !== name);
const skipped = (name: string) => jobs.map(job => job.name === name ? { ...job, conclusion: "skipped" } : job);
test.each<[string, Partial<CiRun>, string]>([
  ["of another workflow", { workflow: ".github/workflows/owned-dependency-update.yml" }, "not CI for a push to main"],
  ["for a pull request", { event: "pull_request" }, "not CI for a push to main"],
  ["on another branch", { branch: "feature" }, "not CI for a push to main"],
  ["that failed", { conclusion: "failure" }, "has not succeeded: failure"],
  ["that was cancelled", { conclusion: "cancelled" }, "has not succeeded: cancelled"],
  ["that goes on", { status: "in_progress", conclusion: null }, "has not succeeded: in_progress"],
  ["that built no programs", { jobs: skipped("Bun's programs") }, "not a full one: Bun's programs didn't run"],
  ["that didn't test the kernel's side", { jobs: without("Runtime") }, "not a full one: Runtime didn't run"],
  ["that left out a browser", { jobs: skipped("Programs in a page (webkit)") }, "Programs in a page (webkit) must be completed/success"],
  ["that knows no such browser", { jobs: without("Programs in a page (firefox)") }, "Expected Programs in a page (chromium)"],
])("refuses a run %s, and downloads nothing", async (_, run, message) => {
  await expect(take({ run })).rejects.toMatchObject({ message: expect.stringContaining(message), downloads: 0 });
});

const short: Partial<CiRun> = { jobs: PROGRAM_JOBS.reduce((left, name) => left.filter(job => job.name !== name), jobs) };
test.each<[string, Setting["before"], string]>([
  ["names the run that tested the same programs", { 120: {}, 121: {}, 122: short }, "Take run 121, which tested the same programs"],
  ["doesn't go past a run that failed", { 120: {}, 121: { conclusion: "cancelled" }, 122: short }, "Run 121 before it has not succeeded either"],
  ["says when there is no full run", { 122: short }, "No earlier run has tested these programs"],
])("refuses a short run, and %s", async (_, before, message) => {
  await expect(take({ run: short, before })).rejects.toMatchObject({ message: expect.stringContaining(message), downloads: 0 });
});

test("refuses a commit that is not on main", async () => {
  await expect(take({ onMain: false })).rejects.toMatchObject({ message: expect.stringContaining("is not on main"), downloads: 0 });
});

test("refuses programs that name another commit than the run", async () => {
  await expect(take({ run: { commit: "9".repeat(40) } })).rejects.toThrow("browser source mismatch");
  await expect(take({ run: { tree: "9".repeat(40) } })).rejects.toThrow("browser source mismatch");
});

test.each(["bun-browser.wasm", "bun-pm.wasm", "bun-tools.wasm"])("refuses a %s with another hash than its receipt", async name => {
  const change = (directory: string) => Bun.write(join(directory, name), appendCustomSection(wasm, "changed", new Uint8Array([1])));
  await expect(take({ change })).rejects.toThrow();
});

test("refuses files without the receipt of their preparation, or with another list", async () => {
  await expect(take({ change: directory => rm(join(directory, "bun-pm.prepared.json")) })).rejects.toThrow("is missing");
  await expect(take({ change: directory => Bun.write(join(directory, "delivery.json"), "{}") })).rejects.toThrow("delivery metadata mismatch");
});

test("refuses what is not the number of a run", async () => {
  const never = () => { throw new Error("asked GitHub"); };
  await expect(takeRelease({ read: never, before: never, isOnMain: never, download: never }, "latest", "/nowhere")).rejects.toThrow("latest is not the number");
});

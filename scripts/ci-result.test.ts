import { expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { expectedFixtureJobs, requireCiSuccess, verifyFixtureJobs } from "./ci-result";

// Tests here start real processes. The limit only catches a hang.
setDefaultTimeout(120_000);

const always = ["selection", "quality", "web-unit", "web-browser"];
const programJobs = ["native-quality", "guests", "runtime", "fixtures"];
const jobIds = always.concat(programJobs);

function fixture(programs = true) {
  const enabled = new Set(always.concat(programs ? programJobs : []));
  return Object.fromEntries(jobIds.map(id => [id, { result: enabled.has(id) ? "success" : "skipped",
    outputs: id === "selection" ? { programs: String(programs) } : {} }]));
}

test("accepts success, and skips only of what was not selected", () => {
  expect(requireCiSuccess(fixture(true))).toBe(true);
  expect(requireCiSuccess(fixture(false))).toBe(false);
  for (const event of ["push", "workflow_dispatch"]) {
    expect(requireCiSuccess(fixture(true), event)).toBe(true);
    expect(() => requireCiSuccess(fixture(false), event)).toThrow("always tests the programs");
  }
});

test.each(jobIds)("rejects failure, cancellation, skips and missing results for selected %s", id => {
  for (const result of ["failure", "cancelled", "skipped", "in_progress", ""]) {
    expect(() => requireCiSuccess({ ...fixture(), [id]: { ...fixture()[id], result } })).toThrow(`${id} must be success`);
  }
  const results = fixture();
  delete results[id];
  expect(() => requireCiSuccess(results)).toThrow();
});

test.each(programJobs)("rejects a run of %s that was not selected", id => {
  expect(() => requireCiSuccess({ ...fixture(false), [id]: { result: "success" } })).toThrow(`${id} must be skipped`);
});

test("rejects draft results, absent or malformed selections and unknown events", () => {
  const draft = Object.fromEntries(jobIds.map(id => [id, { result: id === "selection" ? "failure" : "skipped", outputs: {} }]));
  expect(() => requireCiSuccess(draft)).toThrow("Invalid CI selection");
  for (const outputs of [{}, { programs: "yes" }, { programs: "" }]) {
    expect(() => requireCiSuccess({ ...fixture(), selection: { result: "success", outputs } })).toThrow("Invalid CI selection");
  }
  expect(() => requireCiSuccess(null)).toThrow();
  for (const event of ["", "schedule", "pull_request_target"]) expect(() => requireCiSuccess(fixture(), event)).toThrow("Invalid CI event");
});

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected workflow object");
  return Object.fromEntries(Object.entries(value));
}

const workflow = object(Bun.YAML.parse(readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8")));
const jobs = object(workflow.jobs);

function steps(id: string): Record<string, unknown>[] {
  const entries = object(jobs[id]).steps;
  if (!Array.isArray(entries)) throw new Error(`Missing ${id} steps`);
  return entries.map(object);
}

test("selection fans out before source probes, with both results retained by the aggregate", () => {
  expect(object(jobs.selection).needs).toBeUndefined();
  expect(object(jobs.quality).needs).toBe("selection");
  expect(object(jobs.selection).outputs).toMatchObject({ base: "${{ steps.refs.outputs.base }}", head: "${{ steps.refs.outputs.head }}" });
  for (const [id, value] of Object.entries(jobs)) {
    if (["quality", "ci-result", "update-status"].includes(id)) continue;
    const job = object(value);
    const dependencies = Array.isArray(job.needs) ? job.needs : [job.needs];
    expect(dependencies, id).not.toContain("quality");
    expect(JSON.stringify(job), id).not.toContain("needs.quality.");
  }
  const selection = JSON.stringify(jobs.selection);
  expect(selection).not.toMatch(/ci-install|bun install|bun run quality|ci-bun-cache/);
  expect(steps("quality").find(step => step.name === "Blocking quality gates")?.env)
    .toMatchObject({ JSCPD_BASE_REF: "${{ needs.selection.outputs.base }}" });
  const publish = steps("quality").find(step => step.name === "Publish the completed dependency cache");
  expect(publish?.if).toBe("github.event_name == 'push' && github.ref == 'refs/heads/main' && steps.bun-dependencies.outputs.cache-hit != 'true'");
  expect(publish?.with).toEqual({ path: ".ci-bun-cache", key: "${{ steps.bun-dependencies.outputs.cache-primary-key }}" });
});

test.each(["refs", "changes"])("selection propagates a failing %s command", id => {
  const command = steps("selection").find(step => step.id === id)?.run;
  if (typeof command !== "string") throw new Error(`Missing ${id} command`);
  const execution = spawnSync("bash", ["-euc", `bun() { return 42; }\n${command}`], {
    env: { ...process.env, GITHUB_EVENT_NAME: "pull_request", GITHUB_REF: "refs/pull/1/merge", BASE: "a".repeat(40), HEAD: "b".repeat(40), GITHUB_OUTPUT: "/dev/null" },
    encoding: "utf8", timeout: 3000,
  });
  expect(execution.status, execution.stderr).toBe(42);
});

test("a draft fails its selection", () => {
  const draft = steps("selection").find(step => step.name === "Require a ready PR");
  expect(draft?.if).toBe("github.event_name == 'pull_request' && github.event.pull_request.draft");
  if (typeof draft?.run !== "string") throw new Error("Missing selection guard");
  expect(spawnSync("bash", ["-euc", draft.run], { encoding: "utf8", timeout: 3000 }).status).toBe(1);
});

test("existing required Code quality name is a final non-skippable gate over every real job", () => {
  const workflow = object(Bun.YAML.parse(readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8")));
  const jobs = object(workflow.jobs);
  const gate = object(jobs["ci-result"]);
  expect(Object.keys(jobs).filter(id => id !== "ci-result" && id !== "update-status").toSorted()).toEqual(jobIds.toSorted());
  if (!Array.isArray(gate.needs)) throw new Error("Missing aggregate dependencies");
  expect(gate.needs.toSorted()).toEqual(jobIds.toSorted());
  expect(gate.name).toBe("Code quality");
  expect(object(jobs.quality).name).toBe("Source quality");
  expect(gate.if).toBe("${{ always() }}");
  expect(gate["continue-on-error"]).toBeUndefined();
  expect(gate["timeout-minutes"]).toBe(5);
  if (!Array.isArray(gate.steps)) throw new Error("Missing aggregate steps");
  const gateSteps = gate.steps.map(object);
  const check = gateSteps.find(step => step.name === "Require every selected CI job to pass");
  expect(gate.permissions).toEqual({ contents: "read", actions: "read" });
  expect(check).toMatchObject({
    env: {
      CI_RESULTS: "${{ toJSON(needs) }}",
      GITHUB_TOKEN: "${{ github.token }}",
      GITHUB_REPOSITORY: "${{ github.repository }}",
      GITHUB_RUN_ID: "${{ github.run_id }}",
      GITHUB_RUN_ATTEMPT: "${{ github.run_attempt }}",
    },
    run: "bun scripts/ci-result.ts",
  });
  expect(check).not.toHaveProperty("if");
  expect(check).not.toHaveProperty("continue-on-error");
  const reporter = object(jobs["update-status"]);
  if (!Array.isArray(reporter.steps)) throw new Error("Missing update reporter steps");
  const report = reporter.steps.map(object).find(step => step.name === "Report each required result on the tested commit");
  expect(report?.run).toContain("Code quality|ci-result|");
  expect(report?.run).not.toContain("Code quality|quality|");
});

test("every browser's job has to pass", () => {
  const { name, strategy } = object(jobs.fixtures);
  const { browser } = object(object(strategy).matrix);
  if (!Array.isArray(browser)) throw new Error("Missing browsers");
  expect(browser.map(one => String(name).replace("${{ matrix.browser }}", String(one)))).toEqual(expectedFixtureJobs);
  const passing = expectedFixtureJobs.map(name => ({ name, status: "completed", conclusion: "success" }));
  const [first, ...others] = passing;
  if (!first) throw new Error("Missing browsers");
  expect(() => verifyFixtureJobs(passing.concat({ ...first, name: "Runtime" }), true)).not.toThrow();
  expect(() => verifyFixtureJobs([{ ...first, conclusion: "cancelled" }, ...others], true)).toThrow("completed/success");
  expect(() => verifyFixtureJobs(others, true)).toThrow("Expected Programs in a page (chromium)");
  expect(() => verifyFixtureJobs(passing.concat(first), true)).toThrow("Expected");
  expect(() => verifyFixtureJobs([], false)).not.toThrow();
  expect(() => verifyFixtureJobs(passing, false)).toThrow("Unexpected matrix job");
});

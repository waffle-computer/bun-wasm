function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Missing CI result object");
  return Object.fromEntries(Object.entries(value));
}

function selected(outputs: Record<string, unknown>, name: string): boolean {
  const value = outputs[name];
  if (value !== "true" && value !== "false") throw new Error(`Invalid CI selection: ${name}`);
  return value === "true";
}

const EVENTS = ["pull_request", "push", "workflow_dispatch"];
/** These run for every change. */
const ALWAYS = ["selection", "quality", "web-unit", "web-browser"] as const;
/** These run when Bun's programs may behave differently. */
const PROGRAMS = ["native-quality", "guests", "runtime", "fixtures"] as const;
/** What GitHub calls those of them that have one job each. */
export const PROGRAM_JOBS = ["Native quality checkpoint", "Bun's programs", "Runtime"] as const;
const FIXTURES = "Programs in a page (";
export const expectedFixtureJobs = ["chromium", "firefox", "webkit"].map(browser => `${FIXTURES}${browser})`);

/** Answers whether the programs were selected. */
export function requireCiSuccess(value: unknown, event = "pull_request"): boolean {
  if (!EVENTS.includes(event)) throw new Error(`Invalid CI event: ${event}`);
  const results = object(value);
  const programs = selected(object(object(results.selection).outputs ?? {}), "programs");
  if (!programs && event !== "pull_request") throw new Error(`A ${event} always tests the programs`);
  const requireResult = (name: string, wanted: string) => {
    const { result } = object(results[name]);
    if (result !== wanted) throw new Error(`${name} must be ${wanted}, got ${String(result)}`);
  };
  for (const name of ALWAYS) requireResult(name, "success");
  for (const name of PROGRAMS) requireResult(name, programs ? "success" : "skipped");
  return programs;
}

/** `needs` has one result for all browsers. This looks at each. */
export function verifyFixtureJobs(jobs: readonly unknown[], programs: boolean): void {
  const legs = jobs.map(object).filter(({ name }) => typeof name === "string" && name.startsWith(FIXTURES));
  if (!programs) {
    const unexpected = legs.find(({ conclusion }) => conclusion !== "skipped");
    if (unexpected) throw new Error(`Unexpected matrix job ${String(unexpected.name)}: ${String(unexpected.conclusion)}`);
    return;
  }
  const names = legs.map(({ name }) => String(name)).toSorted();
  if (JSON.stringify(names) !== JSON.stringify(expectedFixtureJobs)) throw new Error(`Expected ${expectedFixtureJobs.join(", ")}, got ${names.join(", ")}`);
  for (const { name, status, conclusion } of legs) {
    if (status !== "completed" || conclusion !== "success") throw new Error(`${String(name)} must be completed/success, got ${String(status)}/${String(conclusion)}`);
  }
}

async function fetchAttemptJobs(repo: string, runId: string, attempt: string, token: string): Promise<unknown[]> {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error("Invalid GITHUB_REPOSITORY");
  if (!/^\d+$/.test(runId) || !/^\d+$/.test(attempt)) throw new Error("Invalid GitHub run identity");
  let all: unknown[] = [];
  const signal = AbortSignal.timeout(20_000);
  for (let page = 1; page <= 10; page++) {
    const response = await fetch(`https://api.github.com/repos/${repo}/actions/runs/${runId}/attempts/${attempt}/jobs?per_page=100&page=${page}`, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" },
      signal,
    });
    if (!response.ok) throw new Error(`Actions jobs API failed with HTTP ${response.status}`);
    const body = object(await response.json());
    if (!Array.isArray(body.jobs) || typeof body.total_count !== "number") throw new Error("Invalid Actions jobs response");
    all = all.concat(body.jobs);
    if (all.length >= body.total_count) return all;
    if (body.jobs.length !== 100) throw new Error("Incomplete Actions jobs page");
  }
  throw new Error("Actions jobs pagination limit exceeded");
}

if (import.meta.main) {
  const input = process.env.CI_RESULTS;
  if (!input) throw new Error("Missing CI_RESULTS");
  const event = process.env.GITHUB_EVENT_NAME ?? "";
  const programs = requireCiSuccess(JSON.parse(input), event);
  const repo = process.env.GITHUB_REPOSITORY ?? "";
  const runId = process.env.GITHUB_RUN_ID ?? "";
  const attempt = process.env.GITHUB_RUN_ATTEMPT ?? "";
  const token = process.env.GITHUB_TOKEN ?? "";
  if (!token) throw new Error("Missing GITHUB_TOKEN");
  verifyFixtureJobs(await fetchAttemptJobs(repo, runId, attempt, token), programs);
  console.log("Every selected CI job and matrix leg passed");
}

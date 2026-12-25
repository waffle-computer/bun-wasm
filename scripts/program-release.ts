/** Takes the programs that CI has built and tested on main. A release publishes exactly those, and never builds them again. */
import { basename } from "node:path";
import { verifyDelivery, type BrowserProgram } from "./ci-browser-program.ts";
import { PROGRAM_JOBS, verifyFixtureJobs } from "./ci-result.ts";

const REPOSITORY = "waffle-computer/bun-wasm";
const WORKFLOW = ".github/workflows/ci.yml";
const MAIN = "main";
export const ARTIFACT = "browser-program";

interface Job { readonly name: string; readonly status: string; readonly conclusion: string | null }
export interface CiRun {
  readonly workflow: string;
  readonly event: string;
  readonly branch: string;
  readonly status: string;
  readonly conclusion: string | null;
  readonly commit: string;
  readonly tree: string;
  readonly jobs: readonly Job[];
}
export interface CiRuns {
  read(id: string): Promise<CiRun>;
  /** The runs for the pushes to main before this one, the last first. */
  before(id: string): Promise<readonly string[]>;
  isOnMain(commit: string): Promise<boolean>;
  download(id: string, artifact: string, directory: string): Promise<void>;
}

const leftOut = ({ jobs }: CiRun): string[] => PROGRAM_JOBS.filter(name => !jobs.some(job => job.name === name && job.conclusion === "success"));
const hasSucceeded = ({ status, conclusion }: CiRun): boolean => status === "completed" && conclusion === "success";

/** Each run compares its commit with the one before it, so the last full run has the same programs when all runs since then ended well. */
async function lastFull(runs: CiRuns, id: string): Promise<string> {
  for (const earlier of await runs.before(id)) {
    const run = await runs.read(earlier);
    if (!hasSucceeded(run)) return `Run ${earlier} before it has not succeeded either, so no run has tested these programs`;
    if (leftOut(run).length === 0) return `Take run ${earlier}, which tested the same programs`;
  }
  return "No earlier run has tested these programs";
}

/** A run ends well without building or testing the programs when its change can't have touched them. */
async function requireFull(runs: CiRuns, id: string, run: CiRun): Promise<void> {
  const missing = leftOut(run);
  if (missing.length > 0) throw new Error(`Run ${id} is not a full one: ${missing.join(", ")} didn't run. ${await lastFull(runs, id)}`);
  verifyFixtureJobs(run.jobs, true);
}

/** Puts the files of the run into `directory`, which has to be empty. */
export async function takeRelease(runs: CiRuns, id: string, directory: string): Promise<BrowserProgram> {
  if (!/^\d+$/.test(id)) throw new Error(`${id} is not the number of a CI run`);
  const run = await runs.read(id);
  const { workflow, event, branch, commit, tree } = run;
  if (workflow !== WORKFLOW || event !== "push" || branch !== MAIN) throw new Error(`Run ${id} is ${workflow} for a ${event} on ${branch}, not CI for a push to ${MAIN}`);
  if (!hasSucceeded(run)) throw new Error(`Run ${id} has not succeeded: ${run.conclusion ?? run.status}`);
  await requireFull(runs, id, run);
  if (!await runs.isOnMain(commit)) throw new Error(`${commit}, which run ${id} tested, is not on ${MAIN}`);
  await runs.download(id, ARTIFACT, directory);
  return verifyDelivery(directory, { head: commit, tree });
}

const gh = (...args: readonly string[]): Promise<string> => Bun.$`gh ${args}`.text();
const api = async <T>(path: string, ...args: readonly string[]): Promise<T> => JSON.parse(await gh("api", `repos/${REPOSITORY}/${path}`, ...args)) as T;

export const githubRuns: CiRuns = {
  async read(id) {
    const [run, pages] = await Promise.all([
      api<{ path: string; event: string; head_branch: string; status: string; conclusion: string | null; head_sha: string; head_commit: { tree_id: string } }>(`actions/runs/${id}`),
      api<{ jobs: Job[] }[]>(`actions/runs/${id}/jobs?per_page=100`, "--paginate", "--slurp"),
    ]);
    return {
      workflow: run.path, event: run.event, branch: run.head_branch, status: run.status, conclusion: run.conclusion,
      commit: run.head_sha, tree: run.head_commit.tree_id, jobs: pages.flatMap(({ jobs }) => jobs),
    };
  },
  async before(id) {
    const { workflow_runs: all } = await api<{ workflow_runs: { id: number }[] }>(`actions/workflows/${basename(WORKFLOW)}/runs?branch=${MAIN}&event=push&per_page=100`);
    return all.map(run => String(run.id)).filter(other => BigInt(other) < BigInt(id));
  },
  isOnMain: async commit => (await api<{ merge_base_commit: { sha: string } }>(`compare/${commit}...${MAIN}`)).merge_base_commit.sha === commit,
  async download(id, artifact, directory) {
    await gh("run", "download", id, "--repo", REPOSITORY, "--name", artifact, "--dir", directory);
  },
};

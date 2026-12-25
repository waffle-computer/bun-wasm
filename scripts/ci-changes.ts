/** Says whether a pull request can change what Bun's programs do. Its CI then builds them, and runs them in the browsers. */
import { execFileSync } from "node:child_process";

const FULL_COMMIT = /^[0-9a-f]{40}$/;
const NO_COMMIT = "0".repeat(40);
/** Everything that isn't named here counts, so that a new folder is tested until somebody says otherwise. */
const OTHER_FOLDERS = [
  "docs/", ".internal/", "examples/", "site/", "sandbox/", "web/tests/", "web/scripts/", "web/src/playground/",
  "scripts/app-matrix/", "scripts/goals-matrix/", "scripts/iphone-smoke/", "scripts/iphone-smoke-watch/", "scripts/performance/",
  "tests/package/",
];
const OTHER_CHECKS = /^checks\/(?:quality|web|web-browser|package-extra|cmake)-[a-z0-9-]+\.json$/;

const changesPrograms = (path: string): boolean =>
  !path.endsWith(".md") && !OTHER_CHECKS.test(path) && !OTHER_FOLDERS.some(folder => path.startsWith(folder));

export const needsPrograms = (paths: readonly string[]): boolean => paths.some(changesPrograms);

export function changedPaths(base: string, head: string, cwd = process.cwd()): string[] {
  if (!FULL_COMMIT.test(base) || !FULL_COMMIT.test(head)) throw new Error("Expected full base and head commit IDs");
  return execFileSync("git", ["diff", "--name-only", "--no-renames", "-z", `${base}...${head}`], { cwd, encoding: "utf8" }).split("\0").filter(Boolean);
}

/** A push to main takes the place of one that still waits, so only a full run covers both. */
export function selectPrograms(event: string, base: string, head: string, cwd?: string): boolean {
  return event !== "pull_request" || base === NO_COMMIT || needsPrograms(changedPaths(base, head, cwd));
}

if (import.meta.main) {
  const [base, head] = process.argv.slice(2);
  if (!base || !head) throw new Error("Usage: ci-changes.ts <base-sha> <head-sha>");
  console.log(`programs=${selectPrograms(process.env.GITHUB_EVENT_NAME ?? "", base, head)}`);
}

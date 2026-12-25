import { afterAll, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { needsPrograms, selectPrograms } from "./ci-changes";

const repository = mkdtempSync(join(tmpdir(), "bun-wasm-ci-changes-"));
afterAll(() => rmSync(repository, { recursive: true }));
const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=test", "-c", "user.email=test@localhost", ...args], { cwd: repository, encoding: "utf8" }).trim();

function commit(path: string, text: string): string {
  mkdirSync(dirname(join(repository, path)), { recursive: true });
  writeFileSync(join(repository, path), text);
  git("add", ".");
  git("commit", "-qm", path);
  return git("rev-parse", "HEAD");
}

git("init", "-q");
const base = commit("crates/one.rs", "one");
const documented = commit("docs/one.md", "one");
const changed = commit("crates/one.rs", "two");

test.each([
  "crates/bunwasm-cli/src/main.rs", "patches/bun/0001.patch", "Cargo.lock", "package.json", "src/install-bun.ts", "web/src/engine-host.js", "web/src/playground/playground.ts", "sandbox/src/sandbox.ts",
  "tests/fixtures/spawn/index.js", "tests/browser/run.ts", "tests/browser/cases/shell-basics/run.sh", "checks/native-spawn.json", "checks/runtime-events.json",
  "scripts/build-bun-browser.sh", "scripts/base-programs.json", ".github/workflows/ci.yml", "a-new-folder/file.ts",
])("%s needs the programs", path => expect(needsPrograms(["docs/network.md", path])).toBe(true));

test.each([
  "README.md", "docs/network.md", "crates/bunwasm-net/README.md", "site/build.ts",
  "web/tests/fs.test.ts", "tests/package/install-bun.test.ts", "tests/speed/run.ts", "checks/web-fs.json", "checks/web-browser-dev-html.json",
])("%s does not need the programs", path => expect(needsPrograms([path])).toBe(false));

test("a pull request is judged by its own changes", () => {
  expect(selectPrograms("pull_request", base, documented, repository)).toBe(false);
  expect(selectPrograms("pull_request", documented, changed, repository)).toBe(true);
  // What main has got since isn't the pull request's change.
  expect(selectPrograms("pull_request", changed, documented, repository)).toBe(false);
});

test.each(["push", "workflow_dispatch"])("a %s always tests the programs", event =>
  expect(selectPrograms(event, base, documented, repository)).toBe(true));

test("refuses what isn't a commit", () => expect(() => selectPrograms("pull_request", "main", documented, repository)).toThrow("full base and head"));

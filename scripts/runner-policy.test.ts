import { expect, test } from "bun:test";
import { join } from "node:path";
import { ADAPTER_SCRIPTS, POLICY_HEADER, RUNNER, runnerHeaders, runnerPolicy, runnerRule } from "./runner-policy";
import { RUNTIME_FILES } from "./runtime-files";

const ROOT = join(import.meta.dir, "..");
const SITE = "https://example.com";

test("the policy names each script of the adapter at its address, and nothing else of the site", () => {
  const [scripts, connections] = runnerPolicy(SITE).split("; ");
  expect(scripts!.split(" ")).toEqual(["script-src"].concat(ADAPTER_SCRIPTS.map(name => `${SITE}/${name}`), "blob:", "'unsafe-eval'", "'wasm-unsafe-eval'"));
  expect(connections).toBe("connect-src 'none'");
});

test("the runner has the policy, and no other file of the site", () => {
  expect(RUNTIME_FILES).toContain(RUNNER);
  const withPolicy = RUNTIME_FILES.filter(name => POLICY_HEADER in runnerHeaders(`/${name}`, SITE));
  expect(withPolicy).toEqual([RUNNER]);
});

test("a site below a path has the adapter at its root", () => {
  expect(runnerPolicy(`${SITE}/playground/`)).toBe(runnerPolicy(SITE));
});

test("the rule for a static host has one line for each part", () => {
  expect(runnerRule(SITE)).toBe(`\n/runner.js\n  ${POLICY_HEADER}: ${runnerPolicy(SITE)}\n`);
});

test("the guide has the policy that our servers send", async () => {
  const guide = await Bun.file(join(ROOT, "docs/guides/embed-in-a-page.md")).text();
  expect(guide).toContain(`Content-Security-Policy: ${runnerPolicy(SITE)}\n`);
});

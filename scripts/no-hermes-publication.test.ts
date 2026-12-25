import { expandedCiWorkflow } from "./fixtures/ci-jsc-workflow";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { pairedEngines, isPairedEngine } from "./engine-kind.ts";
import { parseProgramInputs } from "./guest-core-receipt.ts";
import { guestBuilds, hash } from "./guest-source-manifest.ts";
import { dormantRustPackages, rustTestPackages } from "./rust-test-packages.ts";
import { discoverChecks } from "./test-checks.ts";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("the builds are those of the browser's own engine, QuickJS, JavaScriptCore and the tools", () => {
  expect(pairedEngines).toEqual(["quickjs", "jsc"]);
  expect(isPairedEngine("spidermonkey")).toBe(true);
  expect(Object.keys(guestBuilds)).toEqual(["browser", "source-cache-browser", "quickjs", "quickjs-minimal", "jsc", "tools", "pm"]);
  for (const kind of ["hermes", "unknown"]) expect(isPairedEngine(kind)).toBe(false);
});

test("old Hermes program input receipts cannot become current paired-engine receipts", () => {
  const content = { selection: { kind: "hermes" }, synthetic: "metadata only, not accepted workload bytes" };
  const value = { schema: 1, scope: "hermes", source: { head: "a".repeat(40), tree: "b".repeat(40) }, content, contentSha256: hash(JSON.stringify(content)) };
  expect(() => parseProgramInputs(value)).toThrow("Invalid program input snapshot");
});

test("normal CI retires Hermes work instead of recording it as passed", () => {
  const workflow = expandedCiWorkflow();
  expect(workflow).not.toMatch(/hermes/i);
  expect(workflow).toContain("name: browser-program");
  expect(discoverChecks().filter(check => check.path.startsWith("scripts/hermes-"))).toEqual([]);
  expect(discoverChecks().filter(check => check.path === "scripts/no-hermes-publication.test.ts").map(check => check.owner)).toEqual(["quality"]);
});

test("normal native compilation excludes only the withdrawn Hermes crates", () => {
  const names = ["bunwasm-runtime", "bunwasm-engine-quickjs", "bunwasm-engine-jsc"].concat(dormantRustPackages);
  const packages = names.map(name => ({ id: name, name }));
  expect(rustTestPackages({ packages, workspace_members: names })).toEqual([
    "-p", "bunwasm-engine-jsc", "-p", "bunwasm-engine-quickjs", "-p", "bunwasm-runtime", "-p", "wasmi_core",
  ]);
  expect(read("scripts/quality-rust.ts")).toContain('dormantRustPackages.flatMap(name => ["--exclude", name])');
});

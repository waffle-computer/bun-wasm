/** `bun pm migrate` on lockfiles that were written for the test. The snapshots are what Bun writes on Linux. */
import { afterAll, afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import assert from "node:assert/strict";
import { comparable, LOCKFILE, Project } from "./project.ts";
import { archivePath, End, ordinaryScenarios, type Scenario, SECRET, secretScenarios } from "./scenarios.ts";

// This only catches a hang.
setDefaultTimeout(60_000);

const NOT_FOUND = { status: 404 };
let served: Scenario["packages"] = [];
let missing: string | undefined;
let askedOutside = 0;
const outside = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(): Response {
  askedOutside++;
  return new Response("nobody may ask here", NOT_FOUND);
} });

function answer(request: Request): Response {
  const path = decodeURIComponent(new URL(request.url).pathname);
  if (path === missing) return new Response("gone", NOT_FOUND);
  const archive = served?.find(item => archivePath(item) === path);
  if (archive) return new Response(Uint8Array.from(archive.archive));
  const name = path.slice(1);
  const versions = served?.filter(item => item.manifest.name === name) ?? [];
  if (versions.length === 0) return new Response("unknown", NOT_FOUND);
  return Response.json({ name, versions: Object.fromEntries(versions.map(item => [
    item.manifest.version,
    { ...item.manifest, dist: { integrity: item.integrity, tarball: server.url.origin + archivePath(item) } },
  ])) });
}
const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: answer });
const registry = server.url.origin;
const at = { registry, external: outside.url.origin };

let project: Project | undefined;
function start(scenario: Scenario): Project {
  served = scenario.packages ?? [];
  missing = undefined;
  askedOutside = 0;
  project = new Project(scenario.registry ?? registry, scenario.env);
  project.write({ "package.json": JSON.stringify(scenario.manifest, null, 2), ...scenario.files });
  return project;
}
afterEach(() => {
  project?.remove();
  project = undefined;
  assert.equal(askedOutside, 0, "a server that nobody has allowed was asked");
});
afterAll(() => Promise.all([server.stop(true), outside.stop(true)]));

async function isRefused(given: Project, because: RegExp | undefined): Promise<string> {
  const migrated = await given.run("pm", "migrate");
  assert.notEqual(migrated.code, 0, migrated.output);
  if (because) assert.match(migrated.output, because);
  const installed = await given.run("install", "--frozen-lockfile");
  assert.notEqual(installed.code, 0, installed.output);
  assert.equal(given.has(LOCKFILE), false);
  return migrated.output + installed.output;
}

describe("as Bun does on Linux", () => {
  for (const scenario of ordinaryScenarios(at)) test(scenario.name, async () => {
    const given = start(scenario);
    if (scenario.end === End.refused) {
      await isRefused(given, scenario.because);
      return;
    }
    expect(comparable(await given.migrated(), registry)).toMatchSnapshot();
    missing = scenario.missing;
    if (scenario.end === End.installs) {
      await given.installsAsItIs(...(scenario.isElsewhere ? ["--lockfile-only"] : []));
      return;
    }
    const { code, output } = await given.run("install", "--frozen-lockfile");
    assert.notEqual(code, 0, output);
  });
});

/** Bun itself keeps the first three. Here no password of an address may reach a lockfile or a terminal. */
describe("a password", () => {
  for (const scenario of secretScenarios(at)) test(scenario.name, async () => {
    const given = start(scenario);
    if (scenario.end === End.refused) {
      const output = await isRefused(given, scenario.because);
      assert.equal(output.includes(SECRET), false, output);
      return;
    }
    const lockfile = await given.migrated();
    assert.equal(lockfile.includes(SECRET), false, lockfile);
    await given.installsAsItIs();
  });
});

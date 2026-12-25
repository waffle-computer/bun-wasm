/** `bun pm migrate` on the lockfiles of Bun's own tests. The snapshots are what Bun writes on Linux. */
import { afterAll, afterEach, expect, setDefaultTimeout, test } from "bun:test";
import assert from "node:assert/strict";
import { cpSync, readdirSync } from "node:fs";
import { join } from "node:path";
import packages from "./packages.json";
import { Project } from "./project.ts";

// This only catches a hang.
setDefaultTimeout(60_000);

const UPSTREAM = join(import.meta.dir, "upstream");
/** Bun's own migration of a lockfile without packages doesn't pass its frozen install. */
const NOT_FROZEN = "pnpm-empty";
/** The one whose packages are installed as well, from their real archives. */
const INSTALLED = "npm-workspace-nested";
const VERSIONS = { "node_modules/abbrev": "1.1.1", "packages/a/node_modules/abbrev": "1.0.4", "packages/b/node_modules/abbrev": "1.1.0" };
const ARCHIVE = /^\/abbrev\/-\/(abbrev-[\d.]+\.tgz)$/;

const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request): Response {
  const path = decodeURIComponent(new URL(request.url).pathname), name = path.slice(1);
  const [, archive] = ARCHIVE.exec(path) ?? [];
  if (archive) return new Response(Bun.file(join(import.meta.dir, "archives", archive)));
  const known: Readonly<Record<string, Readonly<Record<string, object>>>> = packages;
  const versions = known[name];
  if (!versions) return new Response("unknown", { status: 404 });
  return Response.json({ name, versions: Object.fromEntries(Object.entries(versions).map(([version, fields]) => [version, { name, version, ...fields }])) });
} });
const registry = server.url.origin;

let project: Project | undefined;
function start(name: string): Project {
  project = new Project(registry);
  cpSync(join(UPSTREAM, name), project.folder, { recursive: true });
  return project;
}
afterEach(() => project?.remove());
afterAll(() => server.stop(true));

for (const name of readdirSync(UPSTREAM).toSorted()) test(name, async () => {
  const given = start(name);
  expect((await given.migrated()).replaceAll(registry, "REGISTRY")).toMatchSnapshot();
  if (name !== NOT_FROZEN) await given.installsAsItIs("--lockfile-only");
});

test("three versions of a package below a workspace each", async () => {
  const given = start(INSTALLED);
  await given.migrated();
  await given.installsAsItIs();
  const installed = Object.keys(VERSIONS).map(folder => [folder, JSON.parse(given.read(join(folder, "package.json"))).version]);
  assert.deepEqual(Object.fromEntries(installed), VERSIONS);
  const { code, output } = await given.run("-e", 'console.log(require("./packages/a/node_modules/abbrev")(["alpha", "beta"]).alpha)');
  assert.equal(code, 0, output);
  assert.match(output, /alpha/);
});

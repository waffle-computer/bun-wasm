import { afterAll, beforeAll, test } from "bun:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runBun } from "./command.ts";
import { createRegistry, packageFixture, type Registry } from "./registry.ts";

let registry: Registry;
beforeAll(async () => {
  registry = await createRegistry([packageFixture("versioned", "2.1.0")]);
  // `^1.0.0` takes the tag `latest` where that is in the range. Here it isn't, so it resolves to 1.1.0.
  registry.latest.set("versioned", "2.1.0");
});
afterAll(() => registry.close());

const run = (directory: string, ...args: string[]) => runBun(directory, args, { env: { NPM_CONFIG_REGISTRY: registry.base } });
const save = (path: string, manifest: object) => writeFileSync(path, JSON.stringify(manifest));
const versionAt = (path: string): string => JSON.parse(readFileSync(join(path, "package.json"), "utf8")).version;

async function inProject(use: (directory: string, manifest: string) => Promise<void>): Promise<void> {
  const directory = mkdtempSync(join(tmpdir(), "bun-wasm-install-update-"));
  try { await use(directory, join(directory, "package.json")); }
  finally { rmSync(directory, { recursive: true, force: true }); }
}

/** A workspace with one member. Answers the path of its manifest. */
function memberOf(directory: string, dependencies: object): string {
  const path = join(directory, "packages/member/package.json");
  mkdirSync(join(directory, "packages/member"), { recursive: true });
  save(path, { name: "member", version: "1.0.0", dependencies });
  return path;
}
const updateMember = (directory: string, names: readonly string[]) => run(directory, ...["update"].concat(names, ["--cwd", join(directory, "packages/member")]));

test("an update removes the dependencies that nothing needs any more", () => inProject(async (directory, manifest) => {
  save(manifest, { dependencies: { "rehoist-parent": "2.0.0" } });
  await run(directory, "install");
  assert.equal(existsSync(join(directory, "node_modules/rehoist-child")), true);
  save(manifest, { dependencies: { "rehoist-parent": "1.0.0" } });
  await run(directory, "update");
  assert.equal(versionAt(join(directory, "node_modules/rehoist-parent")), "1.0.0");
  assert.equal(existsSync(join(directory, "node_modules/rehoist-child")), false);
}));

const SELECTIONS = [["versioned"], []] as const;
for (const names of SELECTIONS) {
  const what = names.length ? "a named dependency" : "all dependencies";
  test(`${what}: an update in a member refreshes its own copy and leaves the root's`, () => inProject(async (directory, manifest) => {
    save(manifest, { workspaces: ["packages/*"], dependencies: { versioned: "2.0.0" } });
    const member = memberOf(directory, { versioned: "1.0.0" });
    await run(directory, "install");
    save(member, { name: "member", version: "1.0.0", dependencies: { versioned: "^1.0.0" } });
    save(manifest, { workspaces: ["packages/*"], dependencies: { versioned: "^2.0.0" } });
    await updateMember(directory, names);
    assert.equal(versionAt(join(directory, "node_modules/versioned")), "2.0.0");
    assert.equal(versionAt(join(directory, "packages/member/node_modules/versioned")), "1.1.0");
  }));

  /** What the root says about the dependency, and the version that it has after the update. */
  const ROOTS = [
    { name: "without it", before: { "is-number": "7.0.0" } },
    { name: "with an exact version", before: { versioned: "1.0.0" }, version: "1.0.0" },
    { name: "with a range that also fits", before: { versioned: "1.0.0" }, after: { versioned: "^1.0.0" }, version: "1.1.0" },
  ] as const;
  for (const root of ROOTS) test(`${what}: an update in a member refreshes a copy that lies in the root, ${root.name}`, () => inProject(async (directory, manifest) => {
    save(manifest, { workspaces: ["packages/*"], dependencies: root.before });
    const member = memberOf(directory, { versioned: "1.0.0" });
    await run(directory, "install");
    if ("after" in root) save(manifest, { workspaces: ["packages/*"], dependencies: root.after });
    save(member, { name: "member", version: "1.0.0", dependencies: { versioned: "^1.0.0" } });
    await updateMember(directory, names);
    const nested = join(directory, "packages/member/node_modules/versioned");
    assert.equal(versionAt(existsSync(nested) ? nested : join(directory, "node_modules/versioned")), "1.1.0");
    if ("version" in root) assert.equal(versionAt(join(directory, "node_modules/versioned")), root.version);
  }));
}

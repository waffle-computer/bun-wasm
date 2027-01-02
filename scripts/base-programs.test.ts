import { afterAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { waffleHostInterface } from "../package.json" with { type: "json" };
import { copyBasePrograms, fetchBasePrograms } from "./base-programs.ts";

const sha256 = (bytes: string) => createHash("sha256").update(bytes).digest("hex");
const scratch = await mkdtemp(join(tmpdir(), "bun-wasm-base-programs-"));
afterAll(() => rm(scratch, { recursive: true }));

const prepared = { output: { sha256: sha256("cat") } };
const cat = { id: "cat", path: "/usr/bin/cat", aliases: ["/bin/cat"], wasm: "coreutils-cat.wasm", prepared };
const family = (name: string, program: typeof cat, bytes: string) => ({ name, waffleHostInterface, programs: [program], artifacts: [{ filename: program.wasm, sha256: sha256(bytes) }] });
const catalog = JSON.stringify({ families: [family("coreutils", cat, "cat"), family("jq", { ...cat, id: "jq", wasm: "jq.wasm" }, "jq")] });
const files = new Map([["catalog.json", catalog], ["coreutils-cat.wasm", "cat"], ["jq.wasm", "jq"]]);
const release = { tag: "v1", sha256: sha256(catalog), families: ["coreutils"] };
const from = (served: ReadonlyMap<string, string>) => async (url: string) => {
  const body = served.get(url.slice(url.lastIndexOf("/") + 1));
  return new Response(body, { status: body === undefined ? 404 : 200 });
};

test("writes the chosen programs and the list that a page reads", async () => {
  const output = join(scratch, "chosen");
  await fetchBasePrograms(output, release, from(files));
  expect(await Bun.file(join(output, "manifest.json")).json()).toEqual({ programs: [{ id: "cat", path: "/usr/bin/cat", aliases: ["/bin/cat"], prepared }] });
  expect(await Bun.file(join(output, "cat.wasm")).text()).toBe("cat");
  expect(existsSync(join(output, "jq.wasm"))).toBe(false);
});

for (const [name, served, given, message] of [
  ["another catalog", new Map(files).set("catalog.json", `${catalog} `), release, "has the digest"],
  ["changed bytes of a program", new Map(files).set("coreutils-cat.wasm", "dog"), release, "has the digest"],
  ["a missing program", new Map([["catalog.json", catalog]]), release, "answered 404"],
  ["a family that the release doesn't have", files, { ...release, families: ["vim"] }, "has no vim"],
] as const) {
  test(`refuses ${name}, and writes no list`, async () => {
    const output = join(scratch, name);
    await expect(fetchBasePrograms(output, given, from(served))).rejects.toThrow(message);
    expect(existsSync(join(output, "manifest.json"))).toBe(false);
  });
}

/** One family as build-recipes leaves it. The bytes of each file are its name. */
async function build(folder: string, name: string, program: object, files: readonly string[], builtFor = waffleHostInterface): Promise<void> {
  const publicFiles = files.map(filename => ({ filename, sha256: sha256(filename) }));
  await Bun.write(join(folder, name, "evidence/manifest.json"), JSON.stringify({ waffleHostInterface: builtFor, programs: [program], publicFiles }));
  for (const file of files) await Bun.write(join(folder, name, "public", file), file);
}

test("takes the programs of a local build, but only those that its manifests describe", async () => {
  const folder = join(scratch, "built"), output = join(scratch, "copied");
  await build(folder, "coreutils", cat, [cat.wasm]);
  await build(folder, "jq", { ...cat, id: "jq", wasm: "jq.wasm" }, ["jq.wasm"]);
  await copyBasePrograms(output, folder, ["coreutils", "jq"]);
  expect((await Bun.file(join(output, "manifest.json")).json()).programs).toHaveLength(2);
  expect(await Bun.file(join(output, "cat.wasm")).text()).toBe(cat.wasm);
  await Bun.write(join(folder, "jq/public/jq.wasm"), "another build");
  await expect(copyBasePrograms(join(scratch, "wrong"), folder, ["jq"])).rejects.toThrow("has the digest");
  await expect(copyBasePrograms(join(scratch, "wrong"), folder, ["vim"])).rejects.toThrow("has no vim");
});

test("refuses a release for another host interface", async () => {
  const older = JSON.stringify({ families: [{ ...family("coreutils", cat, "cat"), waffleHostInterface: waffleHostInterface - 1 }] });
  const output = join(scratch, "older release");
  await expect(fetchBasePrograms(output, { ...release, sha256: sha256(older) }, from(new Map(files).set("catalog.json", older)))).rejects.toThrow("host interface");
  expect(existsSync(join(output, "manifest.json"))).toBe(false);
});

test("refuses a local build for another host interface", async () => {
  const folder = join(scratch, "older");
  await build(folder, "coreutils", cat, [cat.wasm], waffleHostInterface - 1);
  await expect(copyBasePrograms(join(scratch, "from older"), folder, ["coreutils"])).rejects.toThrow("host interface");
});

test("brings the files along that a program goes on in after fork, and says where they are", async () => {
  const folder = join(scratch, "forking"), output = join(scratch, "with copies");
  const copies = ["bash.fork.wasm", "bash.fork-rest.wasm"], names = ["bash.wasm"].concat(copies);
  await build(folder, "bash", { id: "bash", path: "/usr/bin/bash", aliases: [], wasm: "bash.wasm", prepared, copies: copies.map(wasm => ({ wasm })) }, names);
  await copyBasePrograms(output, folder, ["bash"]);
  const { programs } = await Bun.file(join(output, "manifest.json")).json();
  expect(programs).toEqual([{ id: "bash", path: "/usr/bin/bash", aliases: [], prepared, copies }]);
  for (const name of names) expect(await Bun.file(join(output, name)).text()).toBe(name);
});

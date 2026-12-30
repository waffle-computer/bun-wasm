import { afterAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { copyBasePrograms, fetchBasePrograms } from "./base-programs.ts";

const sha256 = (bytes: string) => createHash("sha256").update(bytes).digest("hex");
const scratch = await mkdtemp(join(tmpdir(), "bun-wasm-base-programs-"));
afterAll(() => rm(scratch, { recursive: true }));

const cat = { id: "cat", path: "/usr/bin/cat", aliases: ["/bin/cat"], wasm: "coreutils-cat.wasm" };
const family = (name: string, program: typeof cat, bytes: string) => ({ name, programs: [program], artifacts: [{ filename: program.wasm, sha256: sha256(bytes) }] });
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
  expect(await Bun.file(join(output, "manifest.json")).json()).toEqual({ programs: [{ id: "cat", path: "/usr/bin/cat", aliases: ["/bin/cat"] }] });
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

test("takes the programs of a folder, but only those that its catalog describes", async () => {
  const folder = join(scratch, "built"), output = join(scratch, "copied");
  for (const [name, text] of files) await Bun.write(join(folder, name), text);
  await copyBasePrograms(output, folder, ["coreutils", "jq"]);
  expect((await Bun.file(join(output, "manifest.json")).json()).programs).toHaveLength(2);
  expect(await Bun.file(join(output, "jq.wasm")).text()).toBe("jq");
  await Bun.write(join(folder, "jq.wasm"), "another build");
  await expect(copyBasePrograms(join(scratch, "wrong"), folder, ["jq"])).rejects.toThrow("has the digest");
});

test("brings the files along that a program goes on in after fork, and says where they are", async () => {
  const folder = join(scratch, "forking"), output = join(scratch, "with copies");
  const copies = [{ wasm: "bash.fork.wasm" }, { wasm: "bash.fork-rest.wasm" }];
  const names = ["bash.wasm"].concat(copies.map(({ wasm }) => wasm));
  const bash = {
    name: "bash",
    programs: [{ id: "bash", path: "/usr/bin/bash", aliases: [], wasm: "bash.wasm", copies }],
    artifacts: names.map(filename => ({ filename, sha256: sha256(filename) })),
  };
  await Bun.write(join(folder, "catalog.json"), JSON.stringify({ families: [bash] }));
  for (const name of names) await Bun.write(join(folder, name), name);
  await copyBasePrograms(output, folder, ["bash"]);
  const { programs } = await Bun.file(join(output, "manifest.json")).json();
  expect(programs).toEqual([{ id: "bash", path: "/usr/bin/bash", aliases: [], copies: ["bash.fork.wasm", "bash.fork-rest.wasm"] }]);
  for (const name of names) expect(await Bun.file(join(output, name)).text()).toBe(name);
});

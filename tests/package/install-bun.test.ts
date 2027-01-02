import { expect, test } from "bun:test";
import { createRuntime } from "waffle";
import { ProgramConflictError } from "waffle/programs";
import { installNames, bunPrograms, programsOf as publishedIn, type BunProgram } from "../../src/install-bun.js";

const BUN = "/usr/bin/bun";
const PACKAGE_MANAGER = "/usr/lib/bun/bun-pm";
const TOOLS = "/usr/lib/bun/bun-tools";

function program(text: string): BunProgram & Required<Pick<BunProgram, "prepared">> {
  const file = { bytes: text.length, sha256: "0".repeat(64) };
  return {
    source: async () => new TextEncoder().encode(text),
    prepared: { revision: 1, source: file, output: file, profile: "ordinary", fork: null, functions: [] },
  };
}

const programsOf = () => ({ bun: program("bun"), packageManager: program("pm"), tools: program("tools") });

test("only Bun has an adapter and all its names follow the installation directory", () => {
  const programs = programsOf();
  const entries = bunPrograms(programs);
  expect(entries.map(entry => entry.path)).toEqual([BUN, PACKAGE_MANAGER, TOOLS]);
  expect(entries.map(entry => entry.adapter)).toEqual(["bun", undefined, undefined]);
  expect(entries[0]?.aliases).toEqual(["/usr/bin/bunx", "/usr/bin/node", "/usr/bin/nodejs"]);
  const other = bunPrograms(programs, "/opt/bin");
  expect(other.map(entry => entry.path)).toEqual(["/opt/bin/bun", PACKAGE_MANAGER, TOOLS]);
  expect(other[0]?.aliases).toEqual(["/opt/bin/bunx", "/opt/bin/node", "/opt/bin/nodejs"]);
});

test("only Bun can preload and the tools are optional", () => {
  const { bun, packageManager } = programsOf();
  const entries = bunPrograms({ bun, packageManager });
  expect(entries.map(entry => entry.path)).toEqual([BUN, PACKAGE_MANAGER]);
  expect(entries.map(entry => Boolean(entry.preload))).toEqual([false, false]);
  expect(bunPrograms(programsOf(), undefined, true).map(entry => Boolean(entry.preload))).toEqual([true, false, false]);
});

test("programs keep the receipts of the published files", () => {
  const file = (url: string) => ({ url, ...program(url).prepared.output, prepared: program(url).prepared });
  const files = { bun: file("bun.wasm"), packageManager: file("bun-pm.wasm"), tools: file("bun-tools.wasm") };
  expect(bunPrograms(publishedIn(files)).map(entry => entry.prepared)).toEqual(Object.values(files).map(entry => entry.prepared));
});

test("a program starts only from the file that was published", async () => {
  const published = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]), changed = new Uint8Array([0, 97, 115, 109, 2, 0, 0, 0]);
  const sha256 = new Bun.CryptoHasher("sha256").update(published).digest("hex");
  await using host = Bun.serve({ port: 0, fetch: ({ url }) => new Response(url.endsWith("/changed") ? changed : published) });
  const at = (path: string): BunProgram => ({ source: { url: `${host.url.origin}/${path}`, sha256, bytes: published.length } });
  const [bun, pm] = bunPrograms({ bun: at("bun"), packageManager: at("changed") });
  if (typeof bun?.source !== "function" || typeof pm?.source !== "function") throw new Error("Missing loader");
  const { signal } = new AbortController();
  expect(await bun.source(signal)).toEqual(published);
  await expect(pm.source(signal)).rejects.toThrow("SHA-256 mismatch");
});

test("a version without published programs asks for them", () => {
  expect(() => publishedIn(null)).toThrow("Give them in `programs`");
});

test("a saved volume upgrades Bun links together and keeps them on a conflict", async () => {
  const runtime = createRuntime({});
  try {
    const fs = runtime.filesystem;
    await fs.ready();
    await fs.mkdirp("/usr/bin");
    const bin = await fs.root("/usr/bin");
    try {
      const source = async (): Promise<Uint8Array> => { throw new Error("unexpected fetch"); };
      const programs = bunPrograms({ bun: { source }, packageManager: { source } }).map(({ adapter: _adapter, ...program }) => program);
      const names = ["bunx", "node", "nodejs"];
      for (const name of names) await bin.symlink("bun", name);
      await fs.mkdirp("/usr/lib/bun");
      await fs.writeFile(PACKAGE_MANAGER, "keep");
      await expect(installNames(runtime, programs)).rejects.toBeInstanceOf(ProgramConflictError);
      for (const name of names) expect(await bin.readlink(name)).toEqual(new TextEncoder().encode("bun"));
      expect(await fs.readText(PACKAGE_MANAGER)).toBe("keep");
      await fs.remove(PACKAGE_MANAGER);
      const installed = await installNames(runtime, programs);
      for (const name of names) expect((await bin.stat(name, { follow: false })).kind).toBe("file");
      await installed.dispose();
      for (const name of names) expect(await fs.lookup("/usr/bin/" + name)).toBeFalsy();
    } finally {
      await bin.close();
    }
  } finally {
    await runtime.dispose();
  }
});

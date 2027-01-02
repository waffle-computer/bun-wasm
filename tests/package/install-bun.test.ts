import { expect, test } from "bun:test";
import { BunNameTakenError, installBun, programsOf as publishedIn, type BunProgram, type BunRuntime } from "../../src/install-bun.js";

const SOCKET = "/run/bun/fetch.sock";
const BUN = "/usr/bin/bun";
const PACKAGE_MANAGER = "/usr/lib/bun/bun-pm";
const TOOLS = "/usr/lib/bun/bun-tools";
const adapter = "https://app.test/bun-adapter.js";

function program(text: string): BunProgram & Required<Pick<BunProgram, "prepared">> {
  const file = { bytes: text.length, sha256: "0".repeat(64) };
  return {
    source: async () => new TextEncoder().encode(text),
    prepared: { revision: 1, source: file, output: file, profile: "ordinary", fork: null, functions: [] },
  };
}

/** A runtime that remembers what it was given. Names in `links` are there already. */
function runtimeWith(links: Record<string, string> = {}) {
  const adapters = new Map<string, unknown>();
  const connects: unknown[] = [];
  const programs = new Map<string, Parameters<BunRuntime["registerProgram"]>[1]>();
  const names = new Map(Object.entries(links));
  const sockets = new Set<string>();
  const register = <T>(all: Map<string, T>, name: string, value: T) => {
    if (all.has(name)) throw new Error(`${name} is taken`);
    all.set(name, value);
    return () => void all.delete(name);
  };
  const runtime: BunRuntime = {
    filesystem: {
      mkdirp: async () => {},
      remove: async path => void sockets.delete(path),
      directoryHandle: async () => ({ handle: 1, release() {} }),
      root: async folder => ({
        async symlink(target, name) {
          if (names.has(`${folder}/${name}`)) throw new Error("EEXIST");
          names.set(`${folder}/${name}`, target);
        },
        async readlink(name) {
          const target = names.get(`${folder}/${name}`);
          if (target === undefined) throw new Error("ENOENT");
          return new TextEncoder().encode(target);
        },
        unlink: async name => names.delete(`${folder}/${name}`),
        async close() {},
      }),
    },
    network: async () => ({
      async listenLocal({ name }) {
        sockets.add(`/run/bun/${name}`);
        const { port1 } = new MessageChannel();
        return { port: port1, close: async () => void sockets.delete(`/run/bun/${name}`) };
      },
    }),
    registerAdapter(name, module, { connect }) {
      connects.push(connect);
      return register(adapters, name, module);
    },
    registerProgram: (path, definition) => register(programs, path, definition),
  };
  return { runtime, adapters, connects, programs, names, sockets };
}

const programsOf = () => ({ bun: program("bun"), packageManager: program("pm"), tools: program("tools") });

test("registers Bun behind its adapter, with its other names and the programs beside it", async () => {
  const { runtime, adapters, connects, programs, names, sockets } = runtimeWith();
  await installBun(runtime, { adapter, programs: programsOf() });
  expect(Array.from(adapters)).toEqual([["bun", adapter]]);
  expect(connects).toEqual([expect.any(Function)]);
  expect(Array.from(programs.keys())).toEqual([BUN, PACKAGE_MANAGER, TOOLS]);
  expect(Array.from(programs.values(), ({ adapter: name }) => name)).toEqual(["bun", undefined, undefined]);
  expect(programs.get(BUN)?.prepared?.revision).toBe(1);
  expect(await programs.get(PACKAGE_MANAGER)?.source()).toEqual(new TextEncoder().encode("pm"));
  expect(Object.fromEntries(names)).toEqual({ "/usr/bin/bunx": "bun", "/usr/bin/node": "bun", "/usr/bin/nodejs": "bun" });
  expect(Array.from(sockets)).toEqual([SOCKET]);
});

test("loads Bun at once when the page asks for it, and nothing else", async () => {
  const preloads = async (preload?: boolean) => {
    const { runtime, programs } = runtimeWith();
    await installBun(runtime, { adapter, programs: programsOf(), preload });
    return Array.from(programs.values(), one => one.preload ?? false);
  };
  expect(await preloads()).toEqual([false, false, false]);
  expect(await preloads(true)).toEqual([true, false, false]);
});

test("takes everything away again, and can be installed anew", async () => {
  const { runtime, adapters, programs, names, sockets } = runtimeWith();
  for (let round = 0; round < 2; round++) {
    const installation = await installBun(runtime, { adapter, programs: programsOf() });
    await installation.remove();
    await installation.remove();
    expect([adapters.size, programs.size, names.size, sockets.size]).toEqual([0, 0, 0, 0]);
  }
});

test("keeps the links of an earlier visit", async () => {
  const { runtime, names } = runtimeWith({ "/usr/bin/node": "bun" });
  await installBun(runtime, { adapter, programs: programsOf() });
  expect(names.get("/usr/bin/node")).toBe("bun");
});

test("refuses a name that is another program, and leaves nothing of its own behind", async () => {
  const { runtime, adapters, programs, names, sockets } = runtimeWith({ "/usr/bin/node": "node-26" });
  const error = await installBun(runtime, { adapter, programs: programsOf() }).catch((reason: unknown) => reason);
  expect(error).toBeInstanceOf(BunNameTakenError);
  expect(error).toMatchObject({ code: "BUN_NAME_TAKEN", path: "/usr/bin/node" });
  expect([adapters.size, programs.size, sockets.size]).toEqual([0, 0, 0]);
  expect(Object.fromEntries(names)).toEqual({ "/usr/bin/node": "node-26" });
});

test("a second installation is refused and doesn't end the first", async () => {
  const { runtime, programs, sockets } = runtimeWith();
  await installBun(runtime, { adapter, programs: programsOf() });
  await expect(installBun(runtime, { adapter, programs: programsOf() })).rejects.toThrow("bun is taken");
  expect(programs.size).toBe(3);
  expect(sockets.size).toBe(1);
});

test("the published files are the programs, with what the release says about them", async () => {
  const file = (name: string) => ({ url: `https://files.test/${name}.gz`, sha256: "0".repeat(64), bytes: 8, prepared: program(name).prepared });
  const programs = publishedIn({ bun: file("bun.wasm"), packageManager: file("bun-pm.wasm"), tools: file("bun-tools.wasm") });
  const system = runtimeWith();
  await installBun(system.runtime, { adapter, programs });
  expect(Array.from(system.programs, ([path, { prepared }]) => [path, prepared?.revision])).toEqual([[BUN, 1], [PACKAGE_MANAGER, 1], [TOOLS, 1]]);
});

test("a program starts only from the file that was published", async () => {
  const published = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]), changed = new Uint8Array([0, 97, 115, 109, 2, 0, 0, 0]);
  const sha256 = new Bun.CryptoHasher("sha256").update(published).digest("hex");
  await using host = Bun.serve({ port: 0, fetch: ({ url }) => new Response(url.endsWith("/changed") ? changed : published) });
  const at = (path: string): BunProgram => ({ source: { url: `${host.url.origin}/${path}`, sha256, bytes: published.length } });
  const { runtime, programs } = runtimeWith();
  await installBun(runtime, { adapter, programs: { bun: at("bun"), packageManager: at("changed") } });
  expect(await programs.get(BUN)?.source()).toEqual(published);
  await expect(programs.get(PACKAGE_MANAGER)?.source()).rejects.toThrow("SHA-256 mismatch");
});

test("a version without published programs asks for them", () => {
  expect(() => publishedIn(null)).toThrow("Give them in `programs`");
});

test("Bun and its aliases can live outside a replaceable system image", async () => {
  const { runtime, programs, names } = runtimeWith({ "/usr/bin/node": "system-node" });
  const installation = await installBun(runtime, { adapter, binDir: "/opt/bin", programs: programsOf() });
  expect(Array.from(programs.keys())).toEqual(["/opt/bin/bun", PACKAGE_MANAGER, TOOLS]);
  expect(Object.fromEntries(names)).toEqual({
    "/usr/bin/node": "system-node",
    "/opt/bin/bunx": "bun",
    "/opt/bin/node": "bun",
    "/opt/bin/nodejs": "bun",
  });
  await installation.remove();
  expect(programs.size).toBe(0);
  expect(Object.fromEntries(names)).toEqual({ "/usr/bin/node": "system-node" });
});

test("a collision reports the chosen path and rolls back only those aliases", async () => {
  const { runtime, programs, names, adapters } = runtimeWith({ "/opt/bin/node": "another", "/usr/bin/bunx": "bun" });
  const start = installBun(runtime, { adapter, binDir: "/opt/bin", programs: programsOf() });
  await expect(start).rejects.toMatchObject({ code: "BUN_NAME_TAKEN", path: "/opt/bin/node" });
  expect(Object.fromEntries(names)).toEqual({ "/opt/bin/node": "another", "/usr/bin/bunx": "bun" });
  expect(programs.size).toBe(0);
  expect(adapters.size).toBe(0);
});

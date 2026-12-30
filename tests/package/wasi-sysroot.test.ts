import { expect } from "bun:test";
import { test } from "./hang-cap.ts";
import { cp, lstat, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { localLibrary } from "../../scripts/wasi-library.ts";
import { buildWasiSysroot, wasiSysrootInputs, type SysrootOptions } from "../../scripts/build-wasi-sysroot.ts";

const OVERLAYS = ["include/c++", "lib/wasm32-wasip1/noeh"];
const LIBRARY = "lib/wasm32-wasip1";
const OBJECTS = ["waffle-process.o", "waffle-sockets.o", "waffle-locks.o"];
const pin = (digit: string) => JSON.stringify({ commit: digit.repeat(40) });

async function writeLibrary(folder: string, libc: string) {
  await Bun.write(join(folder, LIBRARY, "libc.a"), libc);
  for (const name of OBJECTS) await Bun.write(join(folder, LIBRARY, name), name);
}

// Only a tiny fake installer runs here. The real library and guests are built in the heavy gate.
async function fixture(run: (options: SysrootOptions) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), "bun-wasm-sysroot-test-"));
  const options = {
    waffle: join(directory, "waffle"),
    sdk: join(directory, "sdk"), output: join(directory, "output"),
  };
  try {
    for (const path of OVERLAYS) await Bun.write(join(options.sdk, "share/wasi-sysroot", path, "part"), `C++ in ${path}`);
    await writeFile(join(options.sdk, "VERSION"), "fake SDK for bootstrap tests\n");
    await Bun.write(join(options.waffle, "scripts/wasi-libc.json"), pin("a"));
    await writeLibrary(join(directory, "released"), "fixture libc");
    await writeFile(join(options.waffle, "scripts/builder.ts"), `
import { cp } from "node:fs/promises";
await cp(${JSON.stringify(join(directory, "released"))}, process.argv[2], { recursive: true });
`);
    await writeFile(join(options.waffle, "scripts/build-wasi-libc.sh"),
      `#!/usr/bin/env bash\nexec "${process.execPath}" "${join(options.waffle, "scripts/builder.ts")}" "$1"\n`);
    await run(options);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function cleanScratch(options: SysrootOptions) {
  expect((await readdir(resolve(options.output, ".."))).filter(name => name.startsWith(".bun-wasm-sysroot-"))).toEqual([]);
  expect(await Bun.file(`${options.output}.lock`).exists()).toBe(false);
  expect((await readdir(resolve(options.output, ".."))).includes("output.lock")).toBe(false);
}

test("sysroot setup joins the library with copies of the SDK's C++ parts, then verifies reuse", async () => {
  await fixture(async options => {
    await buildWasiSysroot(options);
    const libc = join(options.output, LIBRARY, "libc.a");
    expect(await Bun.file(libc).text()).toBe("fixture libc");
    const receipt = await Bun.file(join(options.output, "bun-wasm-sysroot.json")).json();
    expect(receipt).toEqual({
      libc: "a".repeat(40), sdkVersion: "fake SDK for bootstrap tests\n",
      overlaysSha256: expect.stringMatching(/^[0-9a-f]{64}$/),
      filesSha256: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    for (const path of OVERLAYS) {
      expect((await lstat(join(options.output, path))).isSymbolicLink()).toBe(false);
      expect(await Bun.file(join(options.output, path, "part")).text()).toBe(`C++ in ${path}`);
    }
    // A rerun must verify the receipt, not invoke the installer again.
    await writeFile(join(options.waffle, "scripts/builder.ts"), "process.exit(99);\n");
    await buildWasiSysroot(options);
    expect(await Bun.file(libc).text()).toBe("fixture libc");
    await cleanScratch(options);
  });
});

for (const name of OBJECTS) test(`a library without ${name} is refused`, async () => {
  await fixture(async options => {
    await rm(join(options.output, "..", "released", LIBRARY, name));
    await expect(buildWasiSysroot(options)).rejects.toThrow(`The C library has no ${LIBRARY}/${name}`);
    expect(await Bun.file(join(options.output, "bun-wasm-sysroot.json")).exists()).toBe(false);
    await cleanScratch(options);
  });
});

test("a local library takes the place of the pinned one and is told apart from it", async () => {
  await fixture(async options => {
    const library = join(options.output, "..", "library");
    await writeLibrary(library, "a library built here");
    await writeFile(join(options.waffle, "scripts/builder.ts"), "process.exit(99);\n");
    const local = { ...options, library };
    await buildWasiSysroot(local);
    expect(await Bun.file(join(options.output, LIBRARY, "libc.a")).text()).toBe("a library built here");
    expect((await Bun.file(join(options.output, "bun-wasm-sysroot.json")).json()).libc).toBe("local");
    await buildWasiSysroot(local);
    await expect(buildWasiSysroot(options)).rejects.toThrow("Sysroot inputs changed");
    await writeLibrary(library, "the next build of it");
    await expect(buildWasiSysroot(local)).rejects.toThrow("Sysroot inputs changed");
    for (const name of OBJECTS) {
      await writeLibrary(library, "a library built here");
      await buildWasiSysroot(local);
      await writeFile(join(library, LIBRARY, name), "the next build of this object");
      await expect(buildWasiSysroot(local)).rejects.toThrow("Sysroot inputs changed");
    }
    await cleanScratch(options);
  });
});

test("reuse refuses another pin, another SDK and changed files, and never rewrites the output", async () => {
  await fixture(async options => {
    await buildWasiSysroot(options);
    const receipt = await Bun.file(join(options.output, "bun-wasm-sysroot.json")).text();
    const changes = [
      [join(options.waffle, "scripts/wasi-libc.json"), pin("b")],
      [join(options.sdk, "VERSION"), "another SDK\n"],
      [join(options.sdk, "share/wasi-sysroot/include/c++/part"), "another C++ header"],
      [join(options.output, "include/c++/part"), "caller changed header"],
      [join(options.output, LIBRARY, "libc.a"), "caller changed libc"],
      ...OBJECTS.map(name => [join(options.output, LIBRARY, name), "caller changed an object"] as const),
    ] as const;
    for (const [path, changed] of changes) {
      const original = await Bun.file(path).text();
      await writeFile(path, changed);
      await expect(buildWasiSysroot(options)).rejects.toThrow("Sysroot inputs changed");
      expect(await Bun.file(path).text()).toBe(changed);
      await writeFile(path, original);
    }
    expect(await Bun.file(join(options.output, "bun-wasm-sysroot.json")).text()).toBe(receipt);
    await buildWasiSysroot(options);
    await rm(join(options.output, LIBRARY, "waffle-locks.o"));
    await expect(buildWasiSysroot(options)).rejects.toThrow("Sysroot inputs changed");
    await cleanScratch(options);
  });
});

test("another version of the runtime with the same library reuses the sysroot", async () => {
  await fixture(async options => {
    const before = await wasiSysrootInputs(options);
    await buildWasiSysroot(options);
    const waffle = `${options.waffle}-new-revision`;
    await cp(options.waffle, waffle, { recursive: true });
    await writeFile(join(waffle, "package.json"), JSON.stringify({ version: "0.0.999", gitHead: "1".repeat(40) }));
    await writeFile(join(waffle, "scripts/builder.ts"), "process.exit(99);\n");
    expect(await wasiSysrootInputs({ ...options, waffle })).toEqual(before);
    await buildWasiSysroot({ ...options, waffle });
    await cleanScratch(options);
  });
});

test("sysroot setup removes its failed stage and claim but preserves pre-existing outputs", async () => {
  await fixture(async options => {
    await writeFile(join(options.waffle, "scripts/builder.ts"), "process.exit(3);\n");
    await expect(buildWasiSysroot(options)).rejects.toThrow("exited 3");
    await cleanScratch(options);
    expect((await readdir(resolve(options.output, ".."))).includes("output")).toBe(false);
    await mkdir(options.output);
    await writeFile(join(options.output, "owner-data"), "preserve me");
    await expect(buildWasiSysroot(options)).rejects.toThrow("Refusing to replace existing sysroot");
    expect(await Bun.file(join(options.output, "owner-data")).text()).toBe("preserve me");
    await cleanScratch(options);
  });
});

test("sysroot setup never steals or removes another builder's claim", async () => {
  await fixture(async options => {
    await mkdir(`${options.output}.lock`);
    await writeFile(join(`${options.output}.lock`, "owner-data"), "another build");
    await expect(buildWasiSysroot(options)).rejects.toThrow();
    expect(await Bun.file(join(`${options.output}.lock`, "owner-data")).text()).toBe("another build");
    expect((await readdir(resolve(options.output, ".."))).filter(name => name.startsWith(".bun-wasm-sysroot-"))).toEqual([]);
  });
});

test("sysroot setup rejects malformed receipts without modifying caller data", async () => {
  await fixture(async options => {
    await mkdir(options.output);
    const receipt = join(options.output, "bun-wasm-sysroot.json");
    await writeFile(receipt, "not JSON");
    await expect(buildWasiSysroot(options)).rejects.toThrow();
    expect(await Bun.file(receipt).text()).toBe("not JSON");
    await cleanScratch(options);
  });
});

test("sysroot interruption terminates its builder and removes only owned stage and claim", async () => {
  await fixture(async options => {
    const started = `${options.output}.started`;
    await writeFile(join(options.waffle, "scripts/builder.ts"), `
await Bun.write(${JSON.stringify(started)}, String(process.pid));
setInterval(() => {}, 1000);
`);
    const driver = join(options.waffle, "scripts/driver.ts");
    await writeFile(driver, `import { buildWasiSysroot } from ${JSON.stringify(resolve(import.meta.dir, "../../scripts/build-wasi-sysroot.ts"))};\nawait buildWasiSysroot(${JSON.stringify(options)});\n`);
    const child = Bun.spawn([process.execPath, driver], { stdout: "ignore", stderr: "pipe" });
    try {
      for (let attempt = 0; attempt < 500 && !await Bun.file(started).exists(); attempt++) await Bun.sleep(10);
      expect(await Bun.file(started).exists()).toBe(true);
      const builderPid = Number(await Bun.file(started).text());
      child.kill("SIGTERM");
      expect(await child.exited).not.toBe(0);
      expect(() => process.kill(builderPid, 0)).toThrow();
      await rm(started);
      await cleanScratch(options);
    } finally {
      if (child.exitCode === null) { child.kill("SIGTERM"); await child.exited; }
    }
  });
});

test("publication stages next to its destination, independently of TMPDIR", async () => {
  await fixture(async options => {
    const observed = `${options.output}.stage`;
    await writeFile(join(options.waffle, "scripts/builder.ts"), `
import { dirname } from "node:path";
await Bun.write(${JSON.stringify(observed)}, dirname(process.argv[2]));
for (const name of ["libc.a", "waffle-process.o", "waffle-sockets.o", "waffle-locks.o"]) await Bun.write(process.argv[2] + "/lib/wasm32-wasip1/" + name, name);
`);
    await buildWasiSysroot(options);
    const stage = await Bun.file(observed).text();
    expect(resolve(stage, "..")).toBe(resolve(options.output, ".."));
    expect(stage).not.toBe(tmpdir());
    await cleanScratch(options);
  });
});


test("a local kit brings the C library along, unless another one is named", () => {
  expect(localLibrary({})).toBeUndefined();
  expect(localLibrary({ BUN_WASM_KIT: "/kit" })).toBe("/kit/sysroot");
  expect(localLibrary({ BUN_WASM_KIT: "/kit", WAFFLE_DEV_SYSROOT: "/built" })).toBe("/built/wasm32-wasip1");
});

test("a sysroot is verified against its own library, as a build with a kit does it", async () => {
  await fixture(async options => {
    const built = join(options.output, "..", "library"), library = options.output;
    await writeLibrary(built, "a library built here");
    await buildWasiSysroot({ ...options, library: built });
    await buildWasiSysroot({ ...options, library });
    await writeFile(join(library, "bun-wasm-sysroot.json"), JSON.stringify({ ...await Bun.file(join(library, "bun-wasm-sysroot.json")).json(), sdkVersion: "another SDK" }));
    await expect(buildWasiSysroot({ ...options, library })).rejects.toThrow("Sysroot inputs changed");
  });
});

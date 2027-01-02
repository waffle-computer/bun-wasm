import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fixtureReceipt, wasm } from "../tests/package/guest-receipt-fixture.ts";
import { guestBuilds, type GuestBuild } from "./guest-source-manifest.ts";
import { publicSettings } from "./public-build.ts";
import { LOCAL_LIBRARY } from "./wasi-library.ts";

const root = join(import.meta.dir, "..");
const scratch = await mkdtemp(join(tmpdir(), "bun-wasm-public-build-"));
afterAll(() => rm(scratch, { recursive: true, force: true }));
const pinned = fixtureReceipt(wasm, "browser").library;

const programs = join(scratch, "programs");
const fetchPrograms = async (folder: string): Promise<void> => void await Bun.write(join(folder, "bash.wasm"), "released");

/** A folder with Bun's programs, as CI delivers them. One of them may link another library. */
async function delivery(name: string, odd?: GuestBuild, library = LOCAL_LIBRARY): Promise<string> {
  const folder = join(scratch, name);
  for (const build of Object.keys(guestBuilds) as GuestBuild[]) {
    const receipt = fixtureReceipt(wasm, build);
    await Bun.write(join(folder, guestBuilds[build].artifact), wasm);
    await Bun.write(join(folder, `${guestBuilds[build].artifact}.build.json`), JSON.stringify(build === odd ? { ...receipt, library } : receipt));
  }
  return folder;
}

test("programs with the pinned library are published, and neither a variable nor an app's .env file chooses others or another output", async () => {
  const guests = await delivery("valid");
  const others = { WAFFLE_PROGRAMS: "/kit/programs", BUN_WASM_APP_OUT: "/elsewhere" };
  await Bun.write(join(programs, "left-over.wasm"), "local");
  const settings = await publicSettings({ env: { BUN_WASM_GUESTS: guests, ...others }, library: pinned, programs, fetchPrograms });
  expect(settings).toEqual({ BUN_WASM_KIT: "", BUN_WASM_APP_OUT: "", BUN_WASM_GUESTS: guests, WAFFLE_PROGRAMS: programs });
  expect(Array.from(new Bun.Glob("*").scanSync(programs))).toEqual(["bash.wasm"]);

  const app = join(scratch, "app");
  await Bun.write(join(app, ".env"), "BUN_WASM_KIT=/kit\nBUN_WASM_GUESTS=/kit/guests\nWAFFLE_PROGRAMS=/kit/programs\nBUN_WASM_APP_OUT=/elsewhere\n");
  await Bun.write(join(app, "build.ts"), `import { appOutput } from ${JSON.stringify(join(root, "scripts/app-output.ts"))};\nconsole.log(JSON.stringify({ ...process.env, output: appOutput(import.meta.dir) }));`);
  const env: NodeJS.ProcessEnv = { ...process.env, ...others, ...settings };
  const built = Bun.spawnSync([process.execPath, "build.ts"], { cwd: app, env });
  expect(JSON.parse(built.stdout.toString())).toMatchObject({ ...settings, output: join(app, "dist") });
});

test("an inherited kit is refused, however good the programs in dist are", async () => {
  await expect(publicSettings({ env: { BUN_WASM_GUESTS: await delivery("beside a kit"), BUN_WASM_KIT: "/kit" }, library: pinned, programs, fetchPrograms })).rejects.toThrow("unset BUN_WASM_KIT");
});

for (const build of Object.keys(guestBuilds) as GuestBuild[]) test(`${build} from an earlier build with a kit is refused`, async () => {
  const guests = await delivery(`local ${build}`, build);
  await expect(publicSettings({ env: { BUN_WASM_GUESTS: guests }, library: pinned, programs, fetchPrograms })).rejects.toThrow("linked with the C library local");
});

test("programs with an older pin, without a receipt or with changed bytes are refused", async () => {
  const older = await delivery("older", "pm", "1".repeat(40));
  await expect(publicSettings({ env: { BUN_WASM_GUESTS: older }, library: pinned, programs, fetchPrograms })).rejects.toThrow("not with the pinned");
  const bare = await delivery("bare");
  await rm(join(bare, "bun-pm.wasm.build.json"));
  await expect(publicSettings({ env: { BUN_WASM_GUESTS: bare }, library: pinned, programs, fetchPrograms })).rejects.toThrow("bun-pm.wasm.build.json");
  const changed = await delivery("changed");
  await Bun.write(join(changed, "bun-tools.wasm"), "another build");
  await expect(publicSettings({ env: { BUN_WASM_GUESTS: changed }, library: pinned, programs, fetchPrograms })).rejects.toThrow("does not match artifact bytes");
});

const written = async (path: string) => (await stat(path).catch(() => undefined))?.mtimeMs;
for (const [name, command, output] of [
  ["the site", [process.execPath, join(root, "site/build.ts")], join(root, "site/dist")],
  ["the playground", ["bash", join(root, "scripts/publish-web.sh")], join(scratch, "stage")],
] as const) test(`the build of ${name} stops at an inherited kit before it writes anything`, async () => {
  const before = await written(output);
  const env = { ...process.env, BUN_WASM_KIT: "/kit", BUN_WASM_GUESTS: await delivery(name), STAGE_DIR: join(scratch, "stage"), PATH: `${join(scratch, "no mesh")}:${process.env.PATH}` };
  const built = Bun.spawnSync(command.slice(), { cwd: scratch, env });
  expect(built.exitCode).not.toBe(0);
  expect(built.stderr.toString()).toContain("unset BUN_WASM_KIT");
  expect(await written(output)).toBe(before);
});

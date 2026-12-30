/**
 * What a build for the public may have in it: Bun's programs linked with the pinned C library, the
 * released programs of the system, and no part of a local kit.
 *
 *   bun scripts/public-build.ts COMMAND…   checks that, and runs the build of an app
 */
import { rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fetchBasePrograms } from "./base-programs";
import { verifyGuestBuildReceipt } from "./guest-build-receipt";
import { guestBuilds } from "./guest-source-manifest";
import { waffleDirectory } from "./waffle-release-inputs";
import { pinnedLibrary } from "./wasi-library";

const ROOT = resolve(import.meta.dir, "..");
/** Not `dist/programs`: that folder may have programs that were built here. */
const PROGRAMS = join(ROOT, "dist/public-programs");

async function checkGuest(path: string, pinned: string): Promise<void> {
  const receipt: unknown = await Bun.file(`${path}.build.json`).json();
  verifyGuestBuildReceipt(await Bun.file(path).bytes(), receipt);
  if (receipt.library !== pinned) throw new Error(`${path} was linked with the C library ${receipt.library}, not with the pinned ${pinned}`);
}

interface PublicBuildOptions {
  readonly env?: NodeJS.ProcessEnv;
  /** The C library that Bun's programs have to be linked with. */
  readonly library?: string;
  /** Where the programs of the system go. */
  readonly programs?: string;
  readonly fetchPrograms?: (folder: string) => Promise<void>;
}

/**
 * The settings for the build of an app, once they are safe. Each has a value, and an empty one where the default is right,
 * because an app's own .env file could set what is missing. The programs of the system are always fetched, and the app is
 * always built in its own dist, from where it is published.
 */
export async function publicSettings({ env = process.env, library, programs = PROGRAMS, fetchPrograms = fetchBasePrograms }: PublicBuildOptions = {}): Promise<Record<string, string>> {
  if (env.BUN_WASM_KIT) throw new Error("A public build takes nothing from a local kit: unset BUN_WASM_KIT");
  const guests = resolve(env.BUN_WASM_GUESTS ?? join(ROOT, "dist"));
  const pinned = library ?? await pinnedLibrary(waffleDirectory(ROOT));
  for (const { artifact } of Object.values(guestBuilds)) await checkGuest(join(guests, artifact), pinned);
  await rm(programs, { recursive: true, force: true });
  await fetchPrograms(programs);
  return { BUN_WASM_KIT: "", BUN_WASM_APP_OUT: "", BUN_WASM_GUESTS: guests, WAFFLE_PROGRAMS: programs };
}

if (import.meta.main) {
  const command = process.argv.slice(2);
  if (!command.length) throw new Error("Usage: bun scripts/public-build.ts COMMAND…");
  const env = { ...process.env, ...await publicSettings() };
  process.exitCode = await Bun.spawn(command, { env, stdin: "inherit", stdout: "inherit", stderr: "inherit" }).exited;
}

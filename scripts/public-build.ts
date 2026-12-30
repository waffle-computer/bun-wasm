/**
 * What a build for the public may have in it: Bun's programs linked with the pinned C library, and no part of a local kit.
 *
 *   bun scripts/public-build.ts COMMAND…   checks that, and runs the build of an app
 */
import { join, resolve } from "node:path";
import { verifyGuestBuildReceipt } from "./guest-build-receipt";
import { guestBuilds } from "./guest-source-manifest";
import { waffleDirectory } from "./waffle-release-inputs";
import { pinnedLibrary } from "./wasi-library";

const ROOT = resolve(import.meta.dir, "..");

async function checkGuest(path: string, pinned: string): Promise<void> {
  const receipt: unknown = await Bun.file(`${path}.build.json`).json();
  verifyGuestBuildReceipt(await Bun.file(path).bytes(), receipt);
  if (receipt.library !== pinned) throw new Error(`${path} was linked with the C library ${receipt.library}, not with the pinned ${pinned}`);
}

/**
 * The settings for the build of an app, once they are safe. Each has a value, and an empty one for the kit, because an app's
 * own .env file could set what is missing.
 */
export async function publicSettings(env: NodeJS.ProcessEnv = process.env, library?: string): Promise<Record<string, string>> {
  if (env.BUN_WASM_KIT) throw new Error("A public build takes nothing from a local kit: unset BUN_WASM_KIT");
  const guests = resolve(env.BUN_WASM_GUESTS ?? join(ROOT, "dist"));
  const pinned = library ?? await pinnedLibrary(waffleDirectory(ROOT));
  for (const { artifact } of Object.values(guestBuilds)) await checkGuest(join(guests, artifact), pinned);
  return { BUN_WASM_KIT: "", BUN_WASM_GUESTS: guests, WAFFLE_PROGRAMS: resolve(env.WAFFLE_PROGRAMS ?? join(ROOT, "dist/programs")) };
}

if (import.meta.main) {
  const command = process.argv.slice(2);
  if (!command.length) throw new Error("Usage: bun scripts/public-build.ts COMMAND…");
  const env = { ...process.env, ...await publicSettings() };
  process.exitCode = await Bun.spawn(command, { env, stdin: "inherit", stdout: "inherit", stderr: "inherit" }).exited;
}

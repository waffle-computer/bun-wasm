/**
 * A folder with parts that have no release yet: the runtime, the C library, the programs of the system and Bun's own programs.
 * Only the variable BUN_WASM_KIT chooses one. Without it everything comes from the pinned releases and from dist.
 */
import { join, resolve } from "node:path";

export interface LocalKit {
  /** The package `@waffle-os/runtime`. */
  readonly runtime: string;
  /** The C library that the guests link, with the C++ parts of the SDK. */
  readonly sysroot: string;
  /** Programs of the base system, with their `manifest.json`. */
  readonly programs: string;
  /** `bun-browser.wasm` and the programs beside it, each with its receipt. */
  readonly guests: string;
}

export function localKit(env: NodeJS.ProcessEnv = process.env): LocalKit | undefined {
  const folder = env.BUN_WASM_KIT;
  if (!folder) return undefined;
  const part = (name: string): string => join(resolve(folder), name);
  return { runtime: part("runtime"), sysroot: part("sysroot"), programs: part("programs"), guests: part("guests") };
}

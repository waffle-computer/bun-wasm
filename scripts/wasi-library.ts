/**
 * Which C library the guests link. Waffle publishes its library and names it in `scripts/wasi-libc.json` of the runtime's package.
 * WAFFLE_DEV_SYSROOT chooses a library that was built here instead: a folder with one folder per target, as Waffle's own tools expect it.
 * A local kit has such a library in its sysroot, so what is built with the kit takes it from there.
 */
import { join } from "node:path";
import { localKit } from "./local-kit";

export const WASI_TARGET = "wasm32-wasip1";
export const WASI_LIBC_PIN = "scripts/wasi-libc.json";
export const SYSROOT_RECEIPT = "bun-wasm-sysroot.json";
/** What stands in a receipt instead of a commit. */
export const LOCAL_LIBRARY = "local";

export interface SysrootReceipt {
  /** The commit of the C library, or `local`. */
  readonly libc: string;
  readonly sdkVersion: string;
  /** Digest of the C++ library and headers that come from the SDK. */
  readonly overlaysSha256: string;
  /** Digest of every file beside this receipt: the library, its objects and headers, and what comes from the SDK. */
  readonly filesSha256: string;
}

export interface SysrootFile {
  readonly path: string;
  readonly sha256: string;
}

/** One digest for the names and bytes of these files. The receipt can't be part of what it describes. */
export function sysrootDigest(files: readonly SysrootFile[]): string {
  const rows = files.filter(({ path }) => path !== SYSROOT_RECEIPT).map(({ path, sha256 }) => `${path}\0${sha256}\n`).toSorted();
  return new Bun.CryptoHasher("sha256").update(rows.join("")).digest("hex");
}

export function isSysrootReceipt(value: unknown): value is SysrootReceipt {
  if (!value || typeof value !== "object") return false;
  return ["libc", "sdkVersion", "overlaysSha256", "filesSha256"].every(key => typeof (value as Record<string, unknown>)[key] === "string");
}

export function localLibrary(env: NodeJS.ProcessEnv = process.env): string | undefined {
  return env.WAFFLE_DEV_SYSROOT ? join(env.WAFFLE_DEV_SYSROOT, WASI_TARGET) : localKit(env)?.sysroot;
}

/** The commit that the runtime's package pins. */
export async function pinnedLibrary(waffle: string): Promise<string> {
  const pin: unknown = await Bun.file(join(waffle, WASI_LIBC_PIN)).json();
  const commit = pin && typeof pin === "object" && "commit" in pin ? pin.commit : undefined;
  if (typeof commit !== "string" || !/^[0-9a-f]{40}$/.test(commit)) throw new Error(`${WASI_LIBC_PIN} of ${waffle} names no commit of the C library`);
  return commit;
}

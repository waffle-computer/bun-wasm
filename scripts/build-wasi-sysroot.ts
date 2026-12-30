/** Makes the sysroot of the guests: Waffle's C library with the C++ library and headers of the WASI SDK. */
import { cp, lstat, mkdir, mkdtemp, readFile, rename, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { waffleNativeInputs } from "./waffle-release-inputs";
import { LOCAL_LIBRARY, SYSROOT_RECEIPT, WASI_TARGET, localLibrary, pinnedLibrary, sysrootDigest, type SysrootFile, type SysrootReceipt } from "./wasi-library";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
/** The SDK has one set of C++ headers. The guests link the library that has no exceptions. */
const OVERLAYS = ["include/c++", `lib/${WASI_TARGET}/noeh`];
/** Every guest links these (env.sh). A library without them is too old. */
const LINKED_OBJECTS = ["waffle-process.o", "waffle-sockets.o", "waffle-locks.o"].map(name => `lib/${WASI_TARGET}/${name}`);
const hash = async (path: string) => new Bun.CryptoHasher("sha256").update(await Bun.file(path).bytes()).digest("hex");

async function exists(path: string): Promise<boolean> {
  try { await lstat(path); return true; }
  catch (error) {
    if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error;
    return false;
  }
}

async function filesOf(sysroot: string): Promise<SysrootFile[]> {
  const paths = Array.from(new Bun.Glob("**/*").scanSync({ cwd: sysroot, dot: true, followSymlinks: true }));
  return Promise.all(paths.map(async path => ({ path, sha256: await hash(join(sysroot, path)) })));
}

/** The files that come from the SDK, by their paths in the sysroot. */
async function overlayFiles(sdk: string): Promise<SysrootFile[]> {
  const files = await Promise.all(OVERLAYS.map(async overlay => {
    const folder = join(stockSysroot(sdk), overlay);
    if (!await exists(folder)) throw new Error(`Missing C++ part of the sysroot: ${folder}`);
    return (await filesOf(folder)).map(({ path, sha256 }) => ({ path: `${overlay}/${path}`, sha256 }));
  }));
  return files.flat();
}

/** What a sysroot has in it that is made from this library. */
async function joinedFiles(library: string, sdk: string): Promise<SysrootFile[]> {
  const own = (await filesOf(library)).filter(({ path }) => !OVERLAYS.some(overlay => path.startsWith(`${overlay}/`)));
  return own.concat(await overlayFiles(sdk));
}

export interface SysrootOptions {
  /** The runtime's package, which pins and installs the C library. */
  readonly waffle: string;
  readonly sdk: string;
  readonly output: string;
  /** A library that was built here, instead of the pinned one. */
  readonly library?: string | undefined;
}

const stockSysroot = (sdk: string): string => join(sdk, "share/wasi-sysroot");

/** Everything that decides what the sysroot has in it, except the bytes of a local library. */
export async function wasiSysrootInputs({ waffle, sdk, library }: Omit<SysrootOptions, "output">): Promise<Omit<SysrootReceipt, "filesSha256">> {
  return {
    libc: library ? LOCAL_LIBRARY : await pinnedLibrary(waffle),
    sdkVersion: await readFile(join(sdk, "VERSION"), "utf8"),
    overlaysSha256: sysrootDigest(await overlayFiles(sdk)),
  };
}

async function verifySysroot(options: SysrootOptions): Promise<void> {
  const { output, library, sdk } = options;
  const found = sysrootDigest(await filesOf(output));
  const filesSha256 = library ? sysrootDigest(await joinedFiles(library, sdk)) : found;
  const expected: SysrootReceipt = { ...await wasiSysrootInputs(options), filesSha256 };
  const receipt: unknown = await Bun.file(join(output, SYSROOT_RECEIPT)).json();
  if (found !== filesSha256 || JSON.stringify(receipt) !== JSON.stringify(expected)) throw new Error(`Sysroot inputs changed: choose a new BUN_WASM_SYSROOT; refusing to replace ${output}`);
}

export async function buildWasiSysroot(options: SysrootOptions): Promise<void> {
  const { waffle, sdk, output, library } = options;
  const receiptPath = join(output, SYSROOT_RECEIPT);
  if (await Bun.file(receiptPath).exists()) {
    await verifySysroot(options);
    console.log(`Bun sysroot verified: ${output}`);
    return;
  }
  const inputs = await wasiSysrootInputs(options);
  // mkdir is the inter-process claim. Never steal a lock or replace an existing output.
  await mkdir(dirname(output), { recursive: true });
  const lock = `${output}.lock`;
  let lockOwned = false;
  let stage: string | undefined;
  let child: ReturnType<typeof Bun.spawn> | undefined;
  let interrupted = false;
  const stop = () => { interrupted = true; child?.kill("SIGTERM"); };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    await mkdir(lock);
    lockOwned = true;
    if (interrupted) throw new Error("Sysroot setup interrupted");
    if (await Bun.file(receiptPath).exists()) throw new Error(`Sysroot appeared during setup: rerun to verify ${output}`);
    // Existing directories, even incomplete ones, remain caller-owned.
    if (await exists(output)) throw new Error(`Refusing to replace existing sysroot: ${output}`);
    // Stage on the destination filesystem so publication cannot cross mounts (EXDEV).
    stage = await mkdtemp(join(dirname(output), ".bun-wasm-sysroot-"));
    const built = join(stage, "sysroot");
    const command = library ? ["cp", "-RL", library, built] : ["bash", join(waffle, "scripts/build-wasi-libc.sh"), built];
    child = Bun.spawn(command, {
      cwd: root, stdin: "ignore", stdout: "inherit", stderr: "inherit",
      env: { ...process.env, WASI_SDK_PATH: sdk, WASI_LIBC_SCRATCH_ROOT: stage },
    });
    const status = await child.exited;
    child = undefined;
    if (interrupted || status !== 0) throw new Error(`Waffle libc setup ${interrupted ? "interrupted" : `exited ${status}`}`);
    for (const path of LINKED_OBJECTS) {
      if (!await exists(join(built, path))) throw new Error(`The C library has no ${path}`);
    }
    // The SDK's C++ library is no second C library: its target headers have __config_site, and libc and
    // every emulation archive stay Waffle's. Copies keep the sysroot whole when the folder moves.
    for (const path of OVERLAYS) {
      await rm(join(built, path), { recursive: true, force: true });
      await cp(join(stockSysroot(sdk), path), join(built, path), { recursive: true, dereference: true });
    }
    const receipt: SysrootReceipt = { ...inputs, filesSha256: sysrootDigest(await filesOf(built)) };
    await Bun.write(join(built, SYSROOT_RECEIPT), JSON.stringify(receipt));
    if (interrupted) throw new Error("Sysroot publication interrupted");
    await rename(built, output);
    console.log(`Bun sysroot ready: ${output}`);
  } finally {
    // Waffle's installer stops its own process group before it exits.
    if (child) { child.kill("SIGTERM"); await child.exited; }
    if (stage) await rm(stage, { recursive: true, force: true });
    if (lockOwned) await rm(lock, { recursive: true });
    process.removeListener("SIGINT", stop);
    process.removeListener("SIGTERM", stop);
  }
}

if (import.meta.main) {
  const sdk = process.env.WASI_SDK_PATH;
  const output = process.env.BUN_WASM_SYSROOT;
  if (!sdk || !output) throw new Error("Source env.sh before building the guest sysroot");
  const options = { waffle: await waffleNativeInputs(root), sdk, output, library: localLibrary() };
  if (process.argv.includes("--inputs")) {
    console.log(new Bun.CryptoHasher("sha256").update(JSON.stringify(await wasiSysrootInputs(options))).digest("hex"));
  } else {
    await buildWasiSysroot(options);
  }
}

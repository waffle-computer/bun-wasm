/** Puts Bun into the files of a Waffle runtime: the programs, their other names, and the page's part of `fetch` and of shared memory. */
import type { Runtime } from "waffle";
import { installPrograms, type PackageProgram, type ProgramInstallation } from "waffle/programs";
import { startFetchService, type StartFetchServiceOptions } from "../web/src/net/start-fetch-service.js";
import { shareObjects } from "../web/src/shared-objects/page.js";
import { BunWasmAssetError, loadFile, type BunWasmFile, type PreparedReceipt, type PublishedPrograms } from "./program-files.js";
import { PUBLISHED_PROGRAMS } from "./published-programs.generated.js";

export interface BunProgram {
  readonly source: BunWasmFile | (() => Promise<Uint8Array>);
  /** The `.prepared.json` beside the file, unless `source` has it. Without it each page has to prepare the program itself. */
  readonly prepared?: PreparedReceipt;
}

export interface BunPrograms {
  readonly bun: BunProgram;
  /** What `bun install` and the other package commands run. */
  readonly packageManager: BunProgram;
  /** What `bun lint`, `bun fmt` and `bun check` run. Without it they say that it is missing. */
  readonly tools?: BunProgram;
}

export interface InstallBunOptions extends StartFetchServiceOptions {
  /** Where the page serves `bun-wasm/adapter` as one file. */
  readonly adapter: string | URL;
  /** Absolute directory for bun, bunx, node and nodejs. Defaults to /usr/bin. */
  readonly binDir?: string;
  /** Without them Bun is what was published with this version of the package. */
  readonly programs?: BunPrograms;
  /** Loads Bun at once and not when somebody first runs it, for a page whose visitors will. */
  readonly preload?: boolean;
}

export interface BunInstallation {
  /** Stops new launches and waits for running programs to finish before taking their services away. */
  remove(): Promise<void>;
}

const DEFAULT_BIN = "/usr/bin";
const PROGRAM = "bun";
/** Bun is all of these, and looks at the name that it was started with. */
const OTHER_NAMES = ["bunx", "node", "nodejs"] as const;
/** `bunwasm-cli` starts them by these paths. */
const COMPANIONS = { packageManager: "/usr/lib/bun/bun-pm", tools: "/usr/lib/bun/bun-tools" } as const;

function definitionOf({ source, prepared }: BunProgram) {
  if (typeof source === "function") return { source, prepared };
  return { source: (signal: AbortSignal) => loadFile(source, url => globalThis.fetch(url, { signal })), prepared: prepared ?? source.prepared };
}

export function programsOf(published: PublishedPrograms | null): BunPrograms {
  if (!published) throw new BunWasmAssetError("No programs were published with this version. Give them in `programs`");
  const { bun, packageManager, tools } = published;
  return { bun: { source: bun }, packageManager: { source: packageManager }, tools: { source: tools } };
}

/** The kernel places all the names together, before any command can start. */
export function bunPrograms(programs: BunPrograms, binDir = DEFAULT_BIN, preload = false): PackageProgram[] {
  const path = (name: string) => `${binDir}/${name}`;
  const entries: PackageProgram[] = [
    { path: path(PROGRAM), aliases: OTHER_NAMES.map(path), adapter: PROGRAM, preload, ...definitionOf(programs.bun) },
    { path: COMPANIONS.packageManager, ...definitionOf(programs.packageManager) },
  ];
  if (programs.tools) entries.push({ path: COMPANIONS.tools, ...definitionOf(programs.tools) });
  return entries;
}

async function place(runtime: Runtime, programs: PackageProgram[], adapter: string | URL) {
  const release = runtime.registerAdapter(PROGRAM, adapter, { connect: shareObjects() });
  try {
    return await installPrograms(runtime, [{ name: PROGRAM, programs }]);
  } finally {
    // The kernel retains the resolved adapter for the installed program.
    release();
  }
}

/** Resolves after every program and alias is in place. Only Bun itself can be preloaded. */
export async function installBun(runtime: Runtime, options: InstallBunOptions): Promise<BunInstallation> {
  const { adapter, binDir, programs = programsOf(PUBLISHED_PROGRAMS), preload, ...service } = options;
  const installed = await place(runtime, bunPrograms(programs, binDir, preload), adapter);
  try {
    const stop = await startFetchService(runtime, service);
    return installation(runtime, installed, stop);
  } catch (error) {
    await installed.dispose();
    throw error;
  }
}

function installation(runtime: Runtime, installed: ProgramInstallation, stop: () => Promise<void>): BunInstallation {
  let stopped: Promise<void> | undefined;
  const finish = () => stopped ??= stop();
  const unregister = runtime.onDispose(finish);
  let removed: Promise<void> | undefined;
  async function remove() {
    try {
      await installed.dispose();
    } finally {
      unregister();
      await finish();
    }
  }
  return { remove: () => removed ??= remove() };
}

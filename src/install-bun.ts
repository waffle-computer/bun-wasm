/** Puts Bun into the files of a Waffle runtime: the programs, their other names, and the page's part of `fetch` and of shared memory. */
import { startFetchService, type FetchServiceRuntime, type StartFetchServiceOptions } from "../web/src/net/start-fetch-service.js";
import { type ConnectedProgram, shareObjects } from "../web/src/shared-objects/page.js";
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

interface ProgramDefinition {
  readonly adapter?: string;
  readonly source: () => Promise<Uint8Array>;
  readonly prepared?: PreparedReceipt;
  readonly preload?: boolean;
}

interface Folder {
  symlink(target: string, path: string): Promise<void>;
  readlink(path: string): Promise<Uint8Array>;
  unlink(path: string): Promise<unknown>;
  close(): Promise<void>;
}

/** What Bun needs of a Waffle runtime. */
export interface BunRuntime extends FetchServiceRuntime {
  readonly filesystem: FetchServiceRuntime["filesystem"] & { root(path: string): Promise<Folder> };
  registerAdapter(name: string, module: string | URL, options: { readonly connect: (program: ConnectedProgram) => void }): () => void;
  registerProgram(path: string, program: ProgramDefinition): () => void;
}

export interface InstallBunOptions extends StartFetchServiceOptions {
  /** Where the page serves `bun-wasm/adapter` as one file. */
  readonly adapter: string | URL;
  /** Without them Bun is what was published with this version of the package. */
  readonly programs?: BunPrograms;
  /** Loads Bun at once and not when somebody first runs it, for a page whose visitors will. */
  readonly preload?: boolean;
}

export interface BunInstallation {
  /** Takes the programs away. Those that run go on, but can't fetch from other computers any more. */
  remove(): Promise<void>;
}

const ADAPTER = "bun";
const BIN = "/usr/bin";
const PROGRAM = "bun";
/** Bun is all of these, and looks at the name that it was started with. */
const OTHER_NAMES = ["bunx", "node", "nodejs"] as const;
/** `bunwasm-cli` starts them by these paths. */
const COMPANIONS = { packageManager: "/usr/lib/bun/bun-pm", tools: "/usr/lib/bun/bun-tools" } as const;

export class BunNameTakenError extends Error {
  readonly code = "BUN_NAME_TAKEN";
  constructor(readonly path: string, cause: unknown) {
    super(`${path} is another program`, { cause });
    this.name = "BunNameTakenError";
  }
}

function definitionOf({ source, prepared }: BunProgram): ProgramDefinition {
  if (typeof source === "function") return { source, prepared };
  return { source: () => loadFile(source, url => globalThis.fetch(url)), prepared: prepared ?? source.prepared };
}

export function programsOf(published: PublishedPrograms | null): BunPrograms {
  if (!published) throw new BunWasmAssetError("No programs were published with this version. Give them in `programs`");
  const { bun, packageManager, tools } = published;
  return { bun: { source: bun }, packageManager: { source: packageManager }, tools: { source: tools } };
}

const isOurs = async (folder: Folder, name: string): Promise<boolean> =>
  new TextDecoder().decode(await folder.readlink(name)) === PROGRAM;

/** Saved files can have the link of an earlier visit. */
async function linkName(folder: Folder, name: string): Promise<void> {
  try {
    await folder.symlink(PROGRAM, name);
  } catch (error) {
    if (await isOurs(folder, name).catch(() => false)) return;
    throw new BunNameTakenError(`${BIN}/${name}`, error);
  }
}

async function inFolder(runtime: BunRuntime, work: (folder: Folder) => Promise<void>): Promise<void> {
  const folder = await runtime.filesystem.root(BIN);
  try {
    await work(folder);
  } finally {
    await folder.close();
  }
}

const unlinkName = (runtime: BunRuntime, name: string): Promise<void> => inFolder(runtime, async folder => {
  if (await isOurs(folder, name).catch(() => false)) await folder.unlink(name);
});

/** Resolves when programs can be started. Bun itself is loaded when somebody first runs it, or from now on with `preload`. */
export async function installBun(runtime: BunRuntime, { adapter, programs = programsOf(PUBLISHED_PROGRAMS), preload, ...service }: InstallBunOptions): Promise<BunInstallation> {
  const undo: (() => unknown)[] = [];
  const installation: BunInstallation = {
    async remove() {
      for (const step of undo.splice(0).toReversed()) await step();
    },
  };
  try {
    undo.push(runtime.registerAdapter(ADAPTER, adapter, { connect: shareObjects() }));
    undo.push(runtime.registerProgram(`${BIN}/${PROGRAM}`, { ...definitionOf(programs.bun), adapter: ADAPTER, preload }));
    undo.push(runtime.registerProgram(COMPANIONS.packageManager, definitionOf(programs.packageManager)));
    if (programs.tools) undo.push(runtime.registerProgram(COMPANIONS.tools, definitionOf(programs.tools)));
    await inFolder(runtime, async folder => {
      for (const name of OTHER_NAMES) {
        await linkName(folder, name);
        undo.push(() => unlinkName(runtime, name));
      }
    });
    undo.push(await startFetchService(runtime, service));
    return installation;
  } catch (error) {
    await installation.remove();
    throw error;
  }
}

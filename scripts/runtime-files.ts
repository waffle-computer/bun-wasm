/**
 * What a page with the runtime and Bun asks its server for, beside its own script: the runtime's Workers, modules and programs,
 * and the JavaScript that Bun brings along. All of it lies at the root of the site, so a page starts its runtime with `files: "/"`.
 */
import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { BunPlugin } from "bun";
import type { ListedProgram } from "./base-programs";
import { localKit } from "./local-kit";
import { ADAPTER_SCRIPTS, RUNNER } from "./runner-policy";
import { sha256, writeGuestTwins } from "./stage-guest-wasm";
import { settleAll } from "./stage-wasm-sidecars";

const ROOT = join(import.meta.dir, "..");
/** Each with its source in the runtime's package. */
const WORKERS = {
  "worker.js": "kernel/worker/worker.ts",
  "disk-worker.js": "kernel/page/disk-worker.ts",
  "admission-worker.js": "kernel/worker/admission/worker.ts",
  "lane-worker.js": "kernel/lane/worker.ts",
  [RUNNER]: "kernel/lane/runner.ts",
  "display-worker.js": "browser/display/worker-entry.ts",
} as const;
const [ADAPTER] = ADAPTER_SCRIPTS;
const ADAPTER_SOURCE = join(ROOT, "web/src/program-adapter.ts");
/** The kernel, its part for programs with their own JavaScript, and what writes the copies of a program that forks. */
const MODULES: Readonly<Record<string, string>> = {
  "kernel.wasm": "kernel/core/kernel.wasm",
  "kernel-lanes.wasm": "kernel/core/kernel-lanes.wasm",
  "wafflify.wasm": "interrupt/wafflify.wasm",
};
export const PROGRAMS = "programs";
const PROGRAM_LIST = "manifest.json";
/** The names of all of it at the root of a site. */
export const RUNTIME_FILES: readonly string[] = Object.keys(WORKERS).concat(ADAPTER, PROGRAMS);

export interface BrowserBundle {
  /** The folder of the package `@waffle-os/runtime`. */
  readonly runtime: string;
  /** What other names lead to. */
  readonly imports?: Readonly<Record<string, string>>;
  readonly minify?: boolean;
}

/** An app and Bun's own sources call the package by two names, and a page must not have it twice. */
export function oneRuntime({ runtime, imports = {} }: BrowserBundle): BunPlugin {
  return {
    name: "one runtime",
    async setup(build) {
      const { exports } = await Bun.file(join(runtime, "package.json")).json() as { exports: Record<string, { browser?: string } | undefined> };
      build.onResolve({ filter: /^(?:waffle|@waffle-os\/runtime)(?:\/|$)/ }, ({ path }) => {
        const part = path.replace(/^(?:waffle|@waffle-os\/runtime)/, ".");
        const file = exports[part]?.browser;
        if (!file) throw new Error(`The runtime has nothing for a browser at ${path}`);
        return { path: join(runtime, file) };
      });
      build.onResolve({ filter: /^[^./]/ }, ({ path }) => Object.hasOwn(imports, path) ? { path: imports[path]! } : undefined);
    },
  };
}

export async function bundleForBrowser(source: string, options: BrowserBundle): Promise<Blob> {
  const built = await Bun.build({ entrypoints: [source], target: "browser", format: "esm", minify: options.minify ?? false, plugins: [oneRuntime(options)] });
  const [output] = built.outputs;
  if (!built.success || !output) throw new AggregateError(built.logs, `cannot build ${source}`);
  return new Blob([await output.arrayBuffer()], { type: "text/javascript" });
}

/** The scripts by the name that each has at the root of the site. */
export async function runtimeScripts(options: BrowserBundle): Promise<Map<string, Blob>> {
  const sources = Object.entries(WORKERS).map(([name, source]) => [name, join(options.runtime, source)] as const).concat([[ADAPTER, ADAPTER_SOURCE]]);
  return new Map(await Promise.all(sources.map(async ([name, source]) => [name, await bundleForBrowser(source, options)] as const)));
}

/** Where the package has the module that a page asks for by this name. */
export function runtimeModule(runtime: string, name: string): string | undefined {
  const source = MODULES[name];
  return source && join(runtime, source);
}

/** A host that knows about compressed files finds one of them beside each program. */
async function writeProgram(from: string, to: string): Promise<void> {
  const bytes = await Bun.file(from).bytes();
  await Bun.write(to, bytes);
  await writeGuestTwins(to, bytes, sha256(bytes));
}

/** Every terminal needs it. */
const FIRST_PROGRAMS: ReadonlySet<string> = new Set(["bash"]);

/** A start waits for all programs in the runtime's list, so that has only the first ones. The page registers the later ones. */
export function splitPrograms(listed: readonly ListedProgram[]): Record<"first" | "later", readonly ListedProgram[]> {
  const unprepared = listed.find(({ prepared }) => !prepared);
  if (unprepared) throw new Error(`The list has no receipt for ${unprepared.id}: write it again with scripts/base-programs.ts`);
  const isFirst = ({ id }: ListedProgram): boolean => FIRST_PROGRAMS.has(id);
  return { first: listed.filter(isFirst), later: listed.filter(program => !isFirst(program)) };
}

/**
 * Writes all of it into the folder of a built site. `programs` has the programs of the system and their list.
 * Answers those that the page has to register.
 */
export async function writeRuntimeFiles(site: string, { runtime, programs }: { readonly runtime: string; readonly programs: string }): Promise<readonly ListedProgram[]> {
  const list = join(programs, PROGRAM_LIST);
  if (!await Bun.file(list).exists()) throw new Error(`${list} is missing: a system needs its programs`);
  await mkdir(join(site, PROGRAMS), { recursive: true });
  const { programs: listed } = await Bun.file(list).json() as { programs: readonly ListedProgram[] };
  const { first, later } = splitPrograms(listed);
  await Bun.write(join(site, PROGRAMS, PROGRAM_LIST), JSON.stringify({ programs: first }));
  const scripts = await runtimeScripts({ runtime, minify: true });
  const names = Array.from(new Bun.Glob("*.wasm").scanSync(programs));
  await settleAll(names.map(name => writeProgram(join(programs, name), join(site, PROGRAMS, name)))
    .concat(Array.from(scripts, async ([name, script]) => void await Bun.write(join(site, name), script)))
    .concat(Object.entries(MODULES).map(([name, source]) => writeProgram(join(runtime, source), join(site, name)))));
  return later;
}

/** The runtime of the local kit, or the one that the app in this folder has installed. */
export function installedRuntime(app: string): string {
  return localKit()?.runtime ?? dirname(Bun.resolveSync("waffle", app));
}

/** Builds the page that runs the fixtures, with the Workers of the runtime, and serves both. */
import { readdirSync } from "node:fs";
import { basename, join } from "node:path";
import type { BunPlugin } from "bun";
import { folderOf } from "./fixtures.ts";
import { Served } from "./plan.ts";

const ROOT = join(import.meta.dir, "../..");
const SERVERS = join(ROOT, "tests/servers");
const PAGE = "<!doctype html><link rel=icon href=data:,><script type=module src=/page.js></script>";
const ISOLATED = { "cross-origin-opener-policy": "same-origin", "cross-origin-embedder-policy": "require-corp" };
const NOT_FOUND = 404;
const IDLE_SECONDS = 120;

export interface SiteFolders {
  /** The package `@waffle-os/runtime`. */
  readonly runtime: string;
  /** Programs of the base system, with their `manifest.json`. */
  readonly programs: string;
  /** `bun-browser.wasm` and the programs beside it. */
  readonly guests: string;
  /** The script of the page. */
  readonly page?: string;
  /** What names in that script lead to, beside the runtime. */
  readonly imports?: Readonly<Record<string, string>>;
}

/** What the runtime asks an app to serve, with the sources in its package. */
const WORKERS = {
  "worker.js": "kernel/worker/worker.ts",
  "disk-worker.js": "kernel/page/disk-worker.ts",
  "admission-worker.js": "kernel/worker/admission-worker.ts",
  "lane-worker.js": "kernel/lane/worker.ts",
  "runner.js": "kernel/lane/runner.ts",
} as const;

const runtimeAt = (folder: string, imports: Readonly<Record<string, string>>): BunPlugin => ({
  name: "waffle runtime",
  setup(build) {
    build.onResolve({ filter: /^[^./]/ }, ({ path }) => Object.hasOwn(imports, path) ? { path: imports[path]! } : undefined);
    build.onResolve({ filter: /^@waffle-os\/runtime$/ }, () => ({ path: join(folder, "index.ts") }));
    build.onResolve({ filter: /^#prepared-receipt$/ }, () => ({ path: join(folder, "interrupt/prepared.ts") }));
  },
});

async function bundle(source: string, { runtime, imports = {} }: SiteFolders): Promise<Blob> {
  const built = await Bun.build({ entrypoints: [source], target: "browser", format: "esm", plugins: [runtimeAt(runtime, imports)] });
  const [output] = built.outputs;
  if (!built.success || !output) throw new AggregateError(built.logs, `cannot build ${source}`);
  return new Blob([await output.arrayBuffer()], { type: "text/javascript" });
}

async function buildScripts(folders: SiteFolders): Promise<Map<string, Blob>> {
  const sources: [string, string][] = Object.entries(WORKERS).map(([name, source]) => [`/${name}`, join(folders.runtime, source)]);
  sources.push(["/page.js", folders.page ?? join(import.meta.dir, "page.ts")], [Served.Adapter, join(ROOT, "web/src/program-adapter.ts")]);
  return new Map(await Promise.all(sources.map(async ([path, source]) => [path, await bundle(source, folders)] as const)));
}

/** Without an entry for the folder itself, which isn't the user's in the guest. A link in it stands for what it names. */
async function archive(folder: string): Promise<Uint8Array<ArrayBuffer>> {
  const tar = Bun.spawn(["tar", "-C", folder, "-chf", "-", "--", ...readdirSync(folder)], { stdout: "pipe", stderr: "inherit" });
  const bytes = await new Response(tar.stdout).bytes();
  if (await tar.exited !== 0) throw new Error(`cannot pack ${folder}`);
  return bytes;
}

async function existing(path: string): Promise<Blob | undefined> {
  const file = Bun.file(path);
  return await file.exists() ? file : undefined;
}

async function findFile(path: string, folders: SiteFolders): Promise<Blob | Uint8Array<ArrayBuffer> | undefined> {
  if (path === "/wafflify.wasm") return existing(join(folders.runtime, "interrupt/wafflify.wasm"));
  if (path === Served.Servers) return archive(SERVERS);
  const name = basename(path);
  if (path.startsWith("/programs/")) return existing(join(folders.programs, name));
  if (path.startsWith("/guests/")) return existing(join(folders.guests, name));
  if (path.startsWith(Served.Fixtures)) return archive(folderOf(basename(name, ".tar")));
  return undefined;
}

/** Answers the address of the page. */
export async function serveSite(folders: SiteFolders): Promise<string> {
  const scripts = await buildScripts(folders);
  const { url } = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    idleTimeout: IDLE_SECONDS,
    async fetch(request) {
      const { pathname } = new URL(request.url);
      if (pathname === "/") return new Response(PAGE, { headers: { ...ISOLATED, "content-type": "text/html" } });
      const file = scripts.get(pathname) ?? await findFile(pathname, folders);
      if (!file) return new Response(null, { status: NOT_FOUND, headers: ISOLATED });
      return new Response(file, { headers: ISOLATED });
    },
  });
  return url.href;
}

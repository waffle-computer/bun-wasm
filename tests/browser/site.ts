/** Builds the page that runs the fixtures, with the Workers of the runtime, and serves both. */
import { readdirSync } from "node:fs";
import { basename, join } from "node:path";
import { runnerHeaders } from "../../scripts/runner-policy.ts";
import { bundleForBrowser, PROGRAMS, runtimeModule, runtimeScripts } from "../../scripts/runtime-files.ts";
import { folderOf } from "./fixtures.ts";
import { Served } from "./plan.ts";

const ROOT = join(import.meta.dir, "../..");
const SERVERS = join(ROOT, "tests/servers");
const PAGE = "<!doctype html><link rel=icon href=data:,><script type=module src=/page.js></script>";
const ISOLATED = { "cross-origin-opener-policy": "same-origin", "cross-origin-embedder-policy": "require-corp" };
/** Stands for what a site answers to its visitor. Any page may read it, so only the runner's policy can keep a program from it. */
const PRIVATE = 'export default "private";';
const READABLE = { "access-control-allow-origin": "*", "cross-origin-resource-policy": "cross-origin", "content-type": "text/javascript" };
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

async function buildScripts({ runtime, imports, page = join(import.meta.dir, "page.ts") }: SiteFolders): Promise<Map<string, Blob>> {
  const [scripts, own] = await Promise.all([runtimeScripts({ runtime }), bundleForBrowser(page, { runtime, imports })]);
  return new Map(Array.from(scripts, ([name, script]) => [`/${name}`, script] as const)).set("/page.js", own);
}

/** Without an entry for the folder itself, which isn't the user's in the guest. A link in it stands for what it names. */
async function archive(folder: string): Promise<Uint8Array<ArrayBuffer>> {
  // tar sorts only the folders it descends into. The guest sees the files in archive order.
  const names = readdirSync(folder).toSorted();
  const tar = Bun.spawn(["tar", "--sort=name", "-C", folder, "-chf", "-", "--", ...names], { stdout: "pipe", stderr: "inherit" });
  const bytes = await new Response(tar.stdout).bytes();
  if (await tar.exited !== 0) throw new Error(`cannot pack ${folder}`);
  return bytes;
}

async function existing(path: string): Promise<Blob | undefined> {
  const file = Bun.file(path);
  return await file.exists() ? file : undefined;
}

async function findFile(path: string, folders: SiteFolders): Promise<Blob | Uint8Array<ArrayBuffer> | undefined> {
  if (path === Served.Servers) return archive(SERVERS);
  const name = basename(path);
  const module = runtimeModule(folders.runtime, name);
  if (module && path === `/${name}`) return existing(module);
  if (path.startsWith(`/${PROGRAMS}/`)) return existing(join(folders.programs, name));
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
      const { pathname, origin } = new URL(request.url);
      if (pathname === "/") return new Response(PAGE, { headers: { ...ISOLATED, "content-type": "text/html" } });
      if (pathname === Served.Private) return new Response(PRIVATE, { headers: READABLE });
      const file = scripts.get(pathname) ?? await findFile(pathname, folders);
      if (!file) return new Response(null, { status: NOT_FOUND, headers: ISOLATED });
      return new Response(file, { headers: { ...ISOLATED, ...runnerHeaders(pathname, origin) } });
    },
  });
  return url.href;
}

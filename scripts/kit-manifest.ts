/**
 * The list of what is in a local kit (scripts/local-kit.ts), so that two results can be compared and a damaged copy is noticed.
 *
 *   bun scripts/kit-manifest.ts write KIT NAME=REVISION…    the revision of every source
 *   bun scripts/kit-manifest.ts check KIT                   fails when a file is missing, changed or not in the list
 */
import { lstat } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { hash } from "./guest-source-manifest";

const MANIFEST = "manifest.json";
const PARTS = ["runtime", "sysroot", "programs", "guests"];
const SHOWN = 20;

interface KitManifest {
  readonly id: string;
  readonly sources: Readonly<Record<string, string>>;
  /** SHA-256 of every file of the kit. */
  readonly files: Readonly<Record<string, string>>;
}

async function digests(kit: string): Promise<Record<string, string>> {
  const paths = Array.from(new Bun.Glob(`{${PARTS.join(",")}}/**/*`).scanSync({ cwd: kit, dot: true, onlyFiles: false })).toSorted();
  const files: Record<string, string> = {};
  for (const path of paths) {
    const entry = await lstat(join(kit, path));
    if (entry.isSymbolicLink()) throw new Error(`A kit has to stay whole when it moves, but ${path} is a link`);
    if (entry.isFile()) files[path] = hash(await Bun.file(join(kit, path)).bytes());
  }
  for (const part of PARTS) {
    if (!Object.keys(files).some(path => path.startsWith(`${part}/`))) throw new Error(`${kit} has no ${part}`);
  }
  return files;
}

export async function writeKitManifest(kit: string, id: string, sources: Readonly<Record<string, string>>): Promise<void> {
  const manifest: KitManifest = { id, sources, files: await digests(kit) };
  await Bun.write(join(kit, MANIFEST), `${JSON.stringify(manifest, null, 2)}\n`);
}

export async function checkKit(kit: string): Promise<KitManifest> {
  const manifest = await Bun.file(join(kit, MANIFEST)).json() as KitManifest;
  const found = await digests(kit);
  const wrong = Object.keys({ ...manifest.files, ...found }).filter(path => manifest.files[path] !== found[path]);
  if (wrong.length) throw new Error(`${kit} differs from its list in ${wrong.length} files: ${wrong.slice(0, SHOWN).join(", ")}`);
  return manifest;
}

function sourcesOf(names: readonly string[]): Record<string, string> {
  return Object.fromEntries(names.map(name => {
    const at = name.indexOf("=");
    if (at < 1 || at === name.length - 1) throw new Error(`Expected NAME=REVISION, not ${name}`);
    return [name.slice(0, at), name.slice(at + 1)];
  }));
}

if (import.meta.main) {
  const [command, folder, ...rest] = process.argv.slice(2);
  if (!folder || (command !== "write" && command !== "check")) throw new Error("Usage: kit-manifest.ts write KIT NAME=REVISION… | check KIT");
  const kit = resolve(folder);
  if (command === "write") await writeKitManifest(kit, basename(kit), sourcesOf(rest));
  const { id, sources, files } = await checkKit(kit);
  console.log(`${id}: ${Object.keys(files).length} files\n${Object.entries(sources).map(([name, revision]) => `  ${name} ${revision}`).join("\n")}`);
}

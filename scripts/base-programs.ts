/**
 * Downloads the programs of the base system, and writes the list of them that the runtime reads in a page.
 *
 *   bun scripts/base-programs.ts dist/programs
 *
 * base-programs.json names the release, the digest of its catalog and the families that a page gets.
 */
import { createHash } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import release from "./base-programs.json" with { type: "json" };

const RELEASES = "https://packages.waffleos.dev/v1/program-releases";
const CATALOG = "catalog.json";
const MANIFEST = "manifest.json";
const DOWNLOAD_MS = 120_000;

interface CatalogProgram { readonly id: string; readonly path: string; readonly aliases: readonly string[]; readonly wasm: string }
interface CatalogFamily {
  readonly name: string;
  readonly programs: readonly CatalogProgram[];
  readonly artifacts: readonly { readonly filename: string; readonly sha256: string }[];
}
export interface ProgramRelease { readonly tag: string; readonly sha256: string; readonly families: readonly string[] }
type Download = (url: string) => Promise<Response>;

const download: Download = url => fetch(url, { signal: AbortSignal.timeout(DOWNLOAD_MS) });

async function verified(url: string, sha256: string, get: Download): Promise<Uint8Array<ArrayBuffer>> {
  const response = await get(url);
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  const actual = createHash("sha256").update(bytes).digest("hex");
  if (actual !== sha256) throw new Error(`${url} has the digest ${actual}, not ${sha256}`);
  return bytes;
}

function familyOf(families: readonly CatalogFamily[], name: string): CatalogFamily {
  const family = families.find(one => one.name === name);
  if (!family) throw new Error(`The release has no ${name}`);
  return family;
}

function digestOf({ name, artifacts }: CatalogFamily, file: string): string {
  const artifact = artifacts.find(({ filename }) => filename === file);
  if (!artifact) throw new Error(`${name} has no ${file}`);
  return artifact.sha256;
}

export async function fetchBasePrograms(output: string, { tag, sha256, families }: ProgramRelease = release, get = download): Promise<void> {
  const base = `${RELEASES}/${tag}/`;
  const catalog = JSON.parse(new TextDecoder().decode(await verified(base + CATALOG, sha256, get))) as { families: CatalogFamily[] };
  const chosen = families.map(name => familyOf(catalog.families, name));
  await mkdir(output, { recursive: true });
  await Promise.all(chosen.flatMap(family => family.programs.map(async ({ id, wasm }) =>
    Bun.write(join(output, `${id}.wasm`), await verified(base + wasm, digestOf(family, wasm), get)))));
  const programs = chosen.flatMap(family => family.programs.map(({ id, path, aliases }) => ({ id, path, aliases })));
  await Bun.write(join(output, MANIFEST), JSON.stringify({ programs }, null, 2) + "\n");
}

if (import.meta.main) {
  const output = process.argv[2];
  if (!output) throw new Error("usage: bun scripts/base-programs.ts OUTPUT");
  await fetchBasePrograms(resolve(output));
}

/**
 * Downloads the programs of the base system, and writes the list of them that the runtime reads in a page.
 *
 *   bun scripts/base-programs.ts dist/programs [FOLDER]
 *
 * base-programs.json names the release, the digest of its catalog and the families that a page gets.
 * FOLDER has programs that were built here instead, with the catalog that a release of them would have.
 */
import { createHash } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import release from "./base-programs.json" with { type: "json" };

const RELEASES = "https://packages.waffleos.dev/v1/program-releases";
const CATALOG = "catalog.json";
const MANIFEST = "manifest.json";
const DOWNLOAD_MS = 120_000;

interface CatalogProgram {
  readonly id: string;
  readonly path: string;
  readonly aliases: readonly string[];
  readonly wasm: string;
  /** Files of their own that the program goes on in after `fork`. */
  readonly copies?: readonly { readonly wasm: string }[];
}
interface CatalogFamily {
  readonly name: string;
  readonly programs: readonly CatalogProgram[];
  readonly artifacts: readonly { readonly filename: string; readonly sha256: string }[];
}
export interface ProgramRelease { readonly tag: string; readonly sha256: string; readonly families: readonly string[] }
type Download = (url: string) => Promise<Response>;

const download: Download = url => fetch(url, { signal: AbortSignal.timeout(DOWNLOAD_MS) });

async function read(url: string, get: Download): Promise<Uint8Array<ArrayBuffer>> {
  const response = await get(url);
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
}

async function verified(url: string, sha256: string, get: Download): Promise<Uint8Array<ArrayBuffer>> {
  const bytes = await read(url, get);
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

async function writePrograms(output: string, base: string, bytes: Uint8Array, families: readonly string[], get: Download): Promise<void> {
  const catalog = JSON.parse(new TextDecoder().decode(bytes)) as { families: CatalogFamily[] };
  const chosen = families.map(name => familyOf(catalog.families, name));
  await mkdir(output, { recursive: true });
  const save = async (family: CatalogFamily, file: string, name: string): Promise<void> =>
    void await Bun.write(join(output, name), await verified(base + file, digestOf(family, file), get));
  await Promise.all(chosen.flatMap(family => family.programs.flatMap(({ id, wasm, copies = [] }) =>
    [save(family, wasm, `${id}.wasm`)].concat(copies.map(copy => save(family, copy.wasm, copy.wasm))))));
  const programs = chosen.flatMap(family => family.programs.map(({ id, path, aliases, copies = [] }) =>
    ({ id, path, aliases, ...(copies.length ? { copies: copies.map(({ wasm }) => wasm) } : {}) })));
  await Bun.write(join(output, MANIFEST), JSON.stringify({ programs }, null, 2) + "\n");
}

export async function fetchBasePrograms(output: string, { tag, sha256, families }: ProgramRelease = release, get = download): Promise<void> {
  const base = `${RELEASES}/${tag}/`;
  await writePrograms(output, base, await verified(base + CATALOG, sha256, get), families, get);
}

/** The same from a folder. Its catalog has no digest to compare with, but the programs have to be those of the catalog. */
export async function copyBasePrograms(output: string, folder: string, families: readonly string[] = release.families): Promise<void> {
  const base = `${pathToFileURL(resolve(folder)).href}/`;
  await writePrograms(output, base, await read(base + CATALOG, download), families, download);
}

if (import.meta.main) {
  const [output, folder] = process.argv.slice(2);
  if (!output) throw new Error("usage: bun scripts/base-programs.ts OUTPUT [FOLDER]");
  await (folder ? copyBasePrograms(resolve(output), folder) : fetchBasePrograms(resolve(output)));
}

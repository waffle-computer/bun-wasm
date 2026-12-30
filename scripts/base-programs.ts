/**
 * Downloads the programs of the base system, and writes the list of them that the runtime reads in a page.
 *
 *   bun scripts/base-programs.ts dist/programs [FOLDER]
 *
 * base-programs.json names the release, the digest of its catalog and the families that a page gets.
 * FOLDER has programs that were built here instead: one folder for each family, as build-recipes leaves it with --bundle-dir.
 */
import { createHash } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { PreparedReceipt } from "../src/program-files";
import { waffleHostInterface } from "../package.json" with { type: "json" };
import release from "./base-programs.json" with { type: "json" };

const RELEASES = "https://packages.waffleos.dev/v1/program-releases";
const CATALOG = "catalog.json";
const MANIFEST = "manifest.json";
const BUILT_MANIFEST = "evidence/manifest.json";
const DOWNLOAD_MS = 120_000;

interface CatalogProgram {
  readonly id: string;
  readonly path: string;
  readonly aliases: readonly string[];
  readonly wasm: string;
  readonly prepared: PreparedReceipt;
  /** Files of their own that the program goes on in after `fork`. */
  readonly copies?: readonly { readonly wasm: string }[];
}
interface CatalogFamily {
  readonly name: string;
  readonly waffleHostInterface: number;
  readonly programs: readonly CatalogProgram[];
  readonly artifacts: readonly { readonly filename: string; readonly sha256: string }[];
}
export interface ProgramRelease { readonly tag: string; readonly sha256: string; readonly families: readonly string[] }
/** A program in the list. Its file lies beside the list, as `<id>.wasm`. */
export interface ListedProgram extends Pick<CatalogProgram, "id" | "path" | "aliases" | "prepared"> {
  readonly copies?: readonly string[];
}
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

interface ChosenFamily extends CatalogFamily {
  /** The address that the names of its files are added to. */
  readonly base: string;
}

function chosenFamily(family: CatalogFamily, base: string): ChosenFamily {
  const { name, waffleHostInterface: built } = family;
  if (built !== waffleHostInterface) throw new Error(`${name} was built for host interface ${built}, not ${waffleHostInterface}`);
  return { ...family, base };
}

function digestOf({ name, artifacts }: CatalogFamily, file: string): string {
  const artifact = artifacts.find(({ filename }) => filename === file);
  if (!artifact) throw new Error(`${name} has no ${file}`);
  return artifact.sha256;
}

async function writePrograms(output: string, chosen: readonly ChosenFamily[], get: Download): Promise<void> {
  await mkdir(output, { recursive: true });
  const save = async (family: ChosenFamily, file: string, name: string): Promise<void> =>
    void await Bun.write(join(output, name), await verified(family.base + file, digestOf(family, file), get));
  await Promise.all(chosen.flatMap(family => family.programs.flatMap(({ id, wasm, copies = [] }) =>
    [save(family, wasm, `${id}.wasm`)].concat(copies.map(copy => save(family, copy.wasm, copy.wasm))))));
  const programs = chosen.flatMap(family => family.programs.map(({ id, path, aliases, prepared, copies = [] }): ListedProgram =>
    ({ id, path, aliases, prepared, ...(copies.length ? { copies: copies.map(({ wasm }) => wasm) } : {}) })));
  await Bun.write(join(output, MANIFEST), JSON.stringify({ programs }, null, 2) + "\n");
}

export async function fetchBasePrograms(output: string, { tag, sha256, families }: ProgramRelease = release, get = download): Promise<void> {
  const base = `${RELEASES}/${tag}/`;
  const catalog = JSON.parse(new TextDecoder().decode(await verified(base + CATALOG, sha256, get))) as { families: CatalogFamily[] };
  const chosen = families.map(name => {
    const family = catalog.families.find(one => one.name === name);
    if (!family) throw new Error(`The release has no ${name}`);
    return chosenFamily(family, base);
  });
  await writePrograms(output, chosen, get);
}

/** What build-recipes writes beside the files of a family. */
interface BuiltFamily {
  readonly waffleHostInterface: number;
  readonly programs: CatalogFamily["programs"];
  readonly publicFiles: CatalogFamily["artifacts"];
}

async function builtFamily(folder: string, name: string): Promise<ChosenFamily> {
  const file = Bun.file(join(folder, name, BUILT_MANIFEST));
  if (!await file.exists()) throw new Error(`${folder} has no ${name}`);
  const { publicFiles, ...built } = await file.json() as BuiltFamily;
  return chosenFamily({ ...built, name, artifacts: publicFiles }, `${pathToFileURL(join(folder, name, "public")).href}/`);
}

export async function copyBasePrograms(output: string, folder: string, families: readonly string[] = release.families): Promise<void> {
  await writePrograms(output, await Promise.all(families.map(name => builtFamily(resolve(folder), name))), download);
}

if (import.meta.main) {
  const [output, folder] = process.argv.slice(2);
  if (!output) throw new Error("usage: bun scripts/base-programs.ts OUTPUT [FOLDER]");
  await (folder ? copyBasePrograms(resolve(output), folder) : fetchBasePrograms(resolve(output)));
}

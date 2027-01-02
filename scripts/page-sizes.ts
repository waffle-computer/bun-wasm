/**
 * How much JavaScript each page loads before it can show anything, and how much it has in all.
 *
 *   bun scripts/page-sizes.ts --json              measures this checkout
 *   bun scripts/page-sizes.ts BEFORE.json AFTER.json   prints a table for a pull request; BEFORE may be absent
 */
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { buildGraph, loadedFirst } from "./page-build";

interface Size { readonly bytes: number; readonly gzip: number }
interface PageSize { readonly first: Size; readonly all: Size }
type Sizes = Readonly<Record<string, PageSize>>;

const ROOT = join(import.meta.dir, "..");
const PAGES = [
  { name: "playground", entry: "web/src/main.ts" },
  { name: "sandbox", entry: "sandbox/src/main.ts" },
  { name: "adapter", entry: "web/src/program-adapter.ts" },
] as const;

const sum = (sizes: readonly Size[]): Size => sizes.reduce((total, { bytes, gzip }) => ({ bytes: total.bytes + bytes, gzip: total.gzip + gzip }), { bytes: 0, gzip: 0 });

const isScript = (name: string): boolean => name.endsWith(".js");

async function sizeOf(path: string): Promise<Size> {
  const bytes = await Bun.file(path).bytes();
  return { bytes: bytes.length, gzip: gzipSync(bytes).length };
}

async function measure(entry: string, scratch: string): Promise<PageSize> {
  const { start, outputs } = await buildGraph(join(ROOT, entry), scratch);
  const sizes = new Map(await Promise.all(Object.keys(outputs).filter(isScript).map(async name => [name, await sizeOf(join(scratch, name))] as const)));
  return {
    first: sum(loadedFirst(start, outputs).filter(isScript).map(name => sizes.get(name)!)),
    all: sum(Array.from(sizes.values())),
  };
}

async function measureAll(): Promise<Sizes> {
  const scratch = await mkdtemp(join(tmpdir(), "bun-wasm-page-sizes-"));
  try {
    const sizes = await Promise.all(PAGES.map(async ({ name, entry }) => [name, await measure(entry, join(scratch, name))] as const));
    return Object.fromEntries(sizes);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

const KIB = 1024;
const kib = (bytes: number): string => `${(bytes / KIB).toFixed(1)} KiB`;
function change(before: number | undefined, after: number): string {
  if (before === undefined) return "";
  const delta = after - before;
  return delta === 0 ? " (same)" : ` (${delta > 0 ? "+" : ""}${kib(delta)})`;
}

export function sizeTable(before: Sizes | undefined, after: Sizes): string {
  const rows = Object.entries(after).flatMap(([name, page]) => (["first", "all"] as const).map(part => {
    const was = before?.[name]?.[part], now = page[part];
    return `| ${name}, ${part === "first" ? "before it starts" : "in all"} | ${kib(now.bytes)}${change(was?.bytes, now.bytes)} | ${kib(now.gzip)}${change(was?.gzip, now.gzip)} |`;
  }));
  const note = before ? "" : "\nThere are no numbers of the base to compare with.\n";
  return `| JavaScript | minified | gzip |\n| --- | --- | --- |\n${rows.join("\n")}\n${note}`;
}

if (import.meta.main) {
  const [first, second] = process.argv.slice(2);
  if (first === "--json") console.log(JSON.stringify(await measureAll(), null, 2));
  else if (first && second) console.log(sizeTable(existsSync(first) ? await Bun.file(first).json() as Sizes : undefined, await Bun.file(second).json() as Sizes));
  else throw new Error("Usage: page-sizes.ts --json | BEFORE.json AFTER.json");
}

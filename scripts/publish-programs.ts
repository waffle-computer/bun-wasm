/**
 * Publishes the programs of a CI run on main, and writes where they are into the package:
 *
 *   bun scripts/publish-programs.ts --run 123456789
 *
 * It reads CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID, and asks GitHub through `gh`. docs/program-publishing.md says more.
 */
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { gunzipSync, gzipSync } from "node:zlib";
import { isPreparedReceipt, type PublishedFile, type PublishedPrograms } from "../src/program-files.ts";
import type { BrowserProgram } from "./ci-browser-program.ts";
import { preparedPath } from "./prepared-receipt.ts";
import { githubRuns, takeRelease } from "./program-release.ts";

const ORIGIN = "https://bun-artifacts.shaulavo.dev";
const BUCKET = "bun-wasm-guests";
export const CACHE_CONTROL = "public, max-age=31536000, immutable, no-transform";
const DESCRIPTOR = fileURLToPath(new URL("../src/published-programs.generated.ts", import.meta.url));
const FILES = { bun: "bun-browser.wasm", packageManager: "bun-pm.wasm", tools: "bun-tools.wasm" } as const satisfies Record<keyof PublishedPrograms, string>;

export interface StoredFile { readonly key: string; readonly gzip: Uint8Array<ArrayBuffer>; readonly published: PublishedFile }
export interface Store {
  /** Asks the storage itself and not the public address, which can have an old answer. Null when it has no such file. */
  read(key: string): Promise<Uint8Array | null>;
  write(key: string, gzip: Uint8Array<ArrayBuffer>): Promise<void>;
  /** What a page gets. */
  fetch(url: string, init: RequestInit): Promise<Response>;
}

const sha256 = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");
const isGzip = (bytes: Uint8Array): boolean => bytes[0] === 0x1f && bytes[1] === 0x8b;

function storedFile({ files }: BrowserProgram, name: string): StoredFile {
  const bytesOf = (wanted: string): Uint8Array => {
    const found = files.find(file => file.name === wanted);
    if (!found) throw new Error(`The run has no ${wanted}`);
    return found.bytes;
  };
  const bytes = bytesOf(name);
  const prepared: unknown = JSON.parse(new TextDecoder().decode(bytesOf(preparedPath(name))));
  if (!isPreparedReceipt(prepared)) throw new Error(`${preparedPath(name)} can't be read`);
  const hash = sha256(bytes);
  const key = `${hash}/${name}.gz`;
  return { key, gzip: gzipSync(bytes, { level: 9 }), published: { url: `${ORIGIN}/${key}`, sha256: hash, bytes: bytes.byteLength, prepared } };
}

function requireSame(answer: Uint8Array, { sha256: hash, bytes }: PublishedFile, where: string): void {
  const content = isGzip(answer) ? gunzipSync(answer) : answer;
  if (content.byteLength !== bytes || sha256(content) !== hash) throw new Error(`${where} has other bytes than the run`);
}

/** Checks what a page of another site gets. */
export async function requirePublic(file: PublishedFile, fetch: Store["fetch"]): Promise<void> {
  const response = await fetch(file.url, { headers: { Origin: "https://example.com" }, redirect: "error" });
  if (response.status !== 200) throw new Error(`${file.url}: HTTP ${response.status}`);
  const wanted = { "content-type": "application/wasm", "content-encoding": "gzip", "cache-control": CACHE_CONTROL, "access-control-allow-origin": "*" };
  for (const [name, value] of Object.entries(wanted)) {
    const given = response.headers.get(name);
    if (given !== value) throw new Error(`${file.url} has ${name}: ${given}, not ${value}`);
  }
  requireSame(await response.bytes(), file, file.url);
}

/** A file that is there already is compared, and never written again. */
async function publish({ key, gzip, published }: StoredFile, store: Store): Promise<PublishedFile> {
  const there = await store.read(key);
  if (there) requireSame(there, published, key);
  else await store.write(key, gzip);
  await requirePublic(published, store.fetch);
  return published;
}

/** Bun comes last, so that a failure before it leaves nothing that looks complete. */
export async function publishPrograms(program: BrowserProgram, store: Store): Promise<PublishedPrograms> {
  const { bun, packageManager, tools } = { bun: storedFile(program, FILES.bun), packageManager: storedFile(program, FILES.packageManager), tools: storedFile(program, FILES.tools) };
  const published = { packageManager: await publish(packageManager, store), tools: await publish(tools, store) };
  return { bun: await publish(bun, store), ...published };
}

export const descriptorSource = (programs: PublishedPrograms): string => `// Written by scripts/publish-programs.ts after a publication. Do not edit by hand.
import type { PublishedPrograms } from "./program-files.js";

export const PUBLISHED_PROGRAMS: PublishedPrograms | null = ${JSON.stringify(programs, null, 2)};
`;

/** Cloudflare's R2, through the Wrangler of the site's lockfile. */
function r2Store(accountId: string, token: string, scratch: string): Store {
  const wrangler = join(fileURLToPath(new URL("../site/node_modules/wrangler/", import.meta.url)), "bin/wrangler.js");
  const objects = `https://api.cloudflare.com/client/v4/accounts/${accountId}/r2/buckets/${BUCKET}/objects`;
  return {
    async read(key) {
      const response = await fetch(`${objects}/${key.split("/").map(encodeURIComponent).join("/")}`, { headers: { Authorization: `Bearer ${token}` } });
      if (response.status === 404) return null;
      if (!response.ok) throw new Error(`The storage can't be read: HTTP ${response.status}`);
      return response.bytes();
    },
    async write(key, gzip) {
      const file = join(scratch, basename(key));
      await Bun.write(file, gzip);
      const env = { ...process.env, CLOUDFLARE_ACCOUNT_ID: accountId, CLOUDFLARE_API_TOKEN: token, WRANGLER_SEND_METRICS: "false" };
      await Bun.$`${process.execPath} ${wrangler} r2 object put ${`${BUCKET}/${key}`} --remote --file ${file} --content-type application/wasm --content-encoding gzip --cache-control ${CACHE_CONTROL}`.cwd(scratch).env(env);
    },
    fetch,
  };
}

if (import.meta.main) {
  const { run } = parseArgs({ options: { run: { type: "string" } } }).values;
  const { CLOUDFLARE_ACCOUNT_ID: account, CLOUDFLARE_API_TOKEN: token } = process.env;
  if (run === undefined) throw new Error("--run is the number of the CI run whose programs are published");
  if (!account || !token) throw new Error("CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN say where to, and are only read from the environment");
  const scratch = await mkdtemp(join(tmpdir(), "bun-wasm-publish-"));
  try {
    const program = await takeRelease(githubRuns, run, join(scratch, "run"));
    const programs = await publishPrograms(program, r2Store(account, token, scratch));
    // Only now, so that a publication that failed leaves the package as it was.
    await Bun.write(DESCRIPTOR, descriptorSource(programs));
    console.log(`Published ${program.delivery.source.head}:\n${Object.values(programs).map(({ url }) => url).join("\n")}`);
  } finally {
    await rm(scratch, { recursive: true });
  }
}

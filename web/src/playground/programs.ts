/** Bun's programs as `web/build.ts` publishes them. */
import type { BunProgram, BunPrograms } from "../../../src/install-bun";
import { type BunWasmFile, loadFile, type PreparedReceipt } from "../../../src/program-files";

export interface PublishedProgram {
  readonly file: BunWasmFile;
  readonly prepared: PreparedReceipt;
}
export type PublishedPrograms = Readonly<Record<keyof BunPrograms, PublishedProgram | undefined>>;

declare global {
  /** Written into the page by its build. */
  var __bunwasmPrograms: PublishedPrograms | undefined;
}

/**
 * A server that knows about compressed files answers the plain address with one. Any other server has only the file
 * that ends in `.gz`, and `loadFile` sees by itself that it has to unpack that.
 */
async function fetchPublished(url: string, build: string): Promise<Response> {
  const at = (path: string): string => `${path}?v=${build}`;
  const answer = await fetch(at(url));
  const isWasm = answer.headers.get("content-type")?.startsWith("application/wasm");
  if (answer.ok && isWasm) return answer;
  await answer.body?.cancel();
  return fetch(at(`${url}.gz`));
}

const programOf = ({ file, prepared }: PublishedProgram): BunProgram => ({
  source: () => loadFile(file, url => fetchPublished(url, file.sha256)),
  prepared,
});

export function publishedPrograms(published = globalThis.__bunwasmPrograms): BunPrograms {
  if (!published?.bun || !published.packageManager) throw new Error("This page was built without Bun. Build it with scripts/build-bun-browser.sh first.");
  const { bun, packageManager, tools } = published;
  return { bun: programOf(bun), packageManager: programOf(packageManager), tools: tools && programOf(tools) };
}

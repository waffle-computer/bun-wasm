/** The file that `prepare-guest.ts` writes beside a program: `bun-pm.prepared.json` for `bun-pm.wasm`. */
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";

const WASM_FILE = /\.wasm(?:\.gz)?$/;
export const preparedPath = (path: string): string => path.replace(WASM_FILE, ".prepared.json");

export async function readPrepared(path: string): Promise<unknown> {
  const receipt = preparedPath(path);
  if (!existsSync(receipt)) throw new Error(`${receipt} is missing. scripts/prepare-guest.ts writes it`);
  return JSON.parse(await readFile(receipt, "utf8"));
}

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
const ROOT = fileURLToPath(new URL("..", import.meta.url));

const PAGE_BYTES = 65536;

const MAX_MEMORY_FILE = "max-memory.txt";

/**
 * One line of decimal bytes: a page multiple, at most 2 GiB (browser hosts still read i32
 * addresses as signed above that). Mirrors `parse` in crates/bunwasm-cli/max_memory.rs, the one
 * Rust parser of the same file.
 */
function parseMemoryAuthority(text: string, file: string): number {
  if (!/^[0-9]+\n$/.test(text)) throw new Error(`${file} holds one line of decimal bytes`);
  const bytes = Number(text.slice(0, -1));
  if (bytes <= 0 || bytes % PAGE_BYTES !== 0 || bytes > 2 ** 31) throw new Error(`${file} must be a page multiple in (0, 2 GiB]`);
  return bytes;
}

export function parseMaxMemory(text: string): number {
  return parseMemoryAuthority(text, MAX_MEMORY_FILE);
}

export function maxMemoryBytes(): number {
  return parseMaxMemory(readFileSync(join(ROOT, "crates/bunwasm-cli", MAX_MEMORY_FILE), "utf8"));
}

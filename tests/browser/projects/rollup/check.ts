/** Rollup's parser, hashes and a bundle. `rollup` is `@rollup/wasm-node` here. */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rollup } from "rollup";
import { parseAst, parseAstAsync } from "rollup/parseAst";

type Hash = (bytes: Uint8Array) => string;
const { xxhashBase16, xxhashBase36, xxhashBase64Url }: Record<string, Hash> = createRequire(import.meta.url)("./node_modules/rollup/dist/native.js");
const source = 'export const answer = "日本語";';

const [statement] = parseAst(source).body;
assert.equal(statement?.type, "ExportNamedDeclaration");
assert.match(JSON.stringify(statement), /日本語/);
assert.equal((await parseAstAsync(source)).body[0]?.type, "ExportNamedDeclaration");
assert.throws(() => parseAst("export const ="), /Unexpected token/);
for (const hash of [xxhashBase16, xxhashBase36, xxhashBase64Url]) {
  assert.ok(hash);
  assert.notEqual(hash(Uint8Array.of(1, 2, 3)), hash(Uint8Array.of(4, 5, 6)));
}

const folder = mkdtempSync(join(tmpdir(), "rollup-"));
const input = join(folder, "entry.js");
writeFileSync(input, source);
const bundle = await rollup({ input });
try {
  const { output: [{ code }] } = await bundle.generate({ format: "es" });
  assert.match(code, /export/);
  assert.match(code, /日本語/);
} finally {
  await bundle.close();
  rmSync(folder, { recursive: true });
}
console.log("parser, hashes and bundle are right");

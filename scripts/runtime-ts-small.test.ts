import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { runtimeSyntax, withoutPrimordials } from "./runtime-syntax";
import ts from "typescript-api";

// Tests here start real processes or browsers. The limit only catches a hang.
setDefaultTimeout(120_000);

const root = resolve(import.meta.dir, "..");
const scratch = mkdtempSync(join(tmpdir(), "bun-wasm-ts-small-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

// Pin the original ASTs at e0c85f29. Ignore only redundant expression parentheses.
// Formats separately permits only its explicit guard delta.
const originals = {
  cookie: "5cc1305618ad7b836b36694847306b57aa21a4a6d8bd977ffd3e5901cc21b34f",
};

for (const [name, hash] of Object.entries(originals)) {
  test(`${name} embeds the original runtime syntax, including strict directives`, () => {
    const output = join(scratch, `${name}.js`);
    const result = Bun.spawnSync(["node", join(root, "scripts/transpile-runtime.ts"), join(root, `crates/bunwasm-runtime/src/js/${name}.ts`), output]);
    expect(result.exitCode).toBe(0);
    // Cookie ignored its argument before it took the captured builtins from it.
    const emitted = withoutPrimordials(readFileSync(output, "utf8")).replace("(function (internal", "(function (_internal");
    expect(createHash("sha256").update(runtimeSyntax(emitted)).digest("hex")).toBe(hash);
  });
}

// Re-pinned for the graph node loops replacing graph.nodes.forEach.
const originalFormats = "a7d355c2dd3e58fe2989cbbc830c6cab0c658a8110f6d7150dfeca504fa1091a";

function formatsSource() {
  const output = join(scratch, "formats.js");
  const result = Bun.spawnSync(["node", join(root, "scripts/transpile-runtime.ts"), join(root, "crates/bunwasm-runtime/src/js/formats.ts"), output]);
  expect(result.exitCode).toBe(0);
  return withoutPrimordials(readFileSync(output, "utf8"));
}

function restoreFormatsGuard(source: string) {
  const changes: [RegExp, string][] = [
    [/const \{ checkSize \} = internal\.require\("formats_limit"\);/g, ""],
    [/let bytes\s*;/g, ""],
    [/bytes = textBytes\(input, true\)/g, "input = textBytes(input, true)"],
    [/bytes = input\._bytes\(\)/g, "input = input._bytes()"],
    [/bytes = internal\.toUint8\(input\)/g, "input = internal.toUint8(input)"],
    [/bytes = textBytes\(input, false\)/g, "input = textBytes(input, false)"],
    [/checkSize\(bytes\);/g, 'if (input.byteLength > 0x7fffffff) throw new RangeError("input.byteLength must be <= 2147483647");'],
    [/native\.parseData\(bytes, format\)/g, "native.parseData(input, format)"],
  ];
  for (const [pattern, original] of changes) {
    if (Array.from(source.matchAll(pattern)).length !== 1) throw new Error(`Expected one guard delta: ${pattern}`);
    source = source.replace(pattern, original);
  }
  return createHash("sha256").update(runtimeSyntax(source)).digest("hex");
}

test("formats differs from the original AST only by the explicit input-limit guard delta", () => {
  const emitted = formatsSource();
  expect(createHash("sha256").update(runtimeSyntax(emitted)).digest("hex")).not.toBe(originalFormats);
  expect(restoreFormatsGuard(emitted)).toBe(originalFormats);
});

test("formats delta proof rejects a missing guard or changed conversion", () => {
  const emitted = formatsSource();
  expect(() => restoreFormatsGuard(emitted.replace("checkSize(bytes);", ";"))).toThrow("Expected one guard delta");
  expect(() => restoreFormatsGuard(emitted.replace("bytes = textBytes(input, true)", "bytes = textBytes(input, false)"))).toThrow("Expected one guard delta");
});

test("formats delta proof still detects unrelated serialization changes", () => {
  const emitted = formatsSource();
  const changed = emitted.replace("Converting circular structure to JSON5", "changed error");
  expect(changed).not.toBe(emitted);
  expect(restoreFormatsGuard(changed)).not.toBe(originalFormats);
});

test("SQLite preserves each emitted runtime token's TypeScript source position", () => {
  const source = join(root, "crates/bunwasm-runtime/src/js/bun_sqlite.ts");
  const output = join(scratch, "sqlite.js");
  const result = Bun.spawnSync(["node", join(root, "scripts/transpile-runtime.ts"), source, output]);
  expect(result.exitCode).toBe(0);
  const original = readFileSync(source, "utf8").split("\n");
  const emitted = readFileSync(output, "utf8");
  const parsed = ts.createSourceFile("sqlite.js", emitted, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  expect(emitted.split("\n").length).toBe(original.length);
  function visit(node: ts.Node) {
    const children = node.getChildren(parsed);
    if (children.length) {
      for (const child of children) visit(child);
      return;
    }
    const start = node.getStart(parsed);
    const { line, character } = parsed.getLineAndCharacterOfPosition(start);
    expect(original[line]?.slice(character, character + node.getWidth(parsed))).toBe(node.getText(parsed));
  }
  visit(parsed);
});

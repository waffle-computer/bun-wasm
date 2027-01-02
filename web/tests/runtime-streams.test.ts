import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { runInNewContext } from "node:vm";
import ts from "typescript-api";

const root = resolve(import.meta.dir, "../..");
const scratch = mkdtempSync(join(process.env.TMPDIR ?? (existsSync("/work/tmp") ? "/work/tmp" : tmpdir()), "bun-wasm-streams-test-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
const js = join(root, "crates/bunwasm-runtime/src/js");

function emit(name: string): string {
  const destination = join(scratch, `${name}.js`);
  const result = Bun.spawnSync(["node", join(root, "scripts/transpile-runtime.ts"), join(js, `${name}.ts`), destination]);
  expect(result.exitCode).toBe(0);
  return readFileSync(destination, "utf8");
}

test("every emitted streams token keeps its final TypeScript line and column", () => {
  const source = readFileSync(join(js, "streams.ts"), "utf8");
  const lines = source.split("\n");
  const emitted = emit("streams");
  const file = ts.createSourceFile("streams.js", emitted, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  expect(emitted.split("\n")).toHaveLength(lines.length);
  function visit(node: ts.Node): void {
    const children = node.getChildren(file);
    if (children.length) {
      for (const child of children) visit(child);
      return;
    }
    const { line, character } = file.getLineAndCharacterOfPosition(node.getStart(file));
    const token = node.getText(file);
    expect(lines[line]?.slice(character, character + token.length)).toBe(token);
  }
  visit(file);
});

function check(source: string) {
  const probe = join(scratch, "probe.ts");
  const config = join(scratch, "tsconfig.json");
  writeFileSync(probe, "declare const internal: BunWasm.Internal;\n" + source);
  writeFileSync(config, JSON.stringify({ extends: join(root, "crates/bunwasm-runtime/tsconfig.json"), include: [], files: [join(js, "runtime.d.ts"), probe] }));
  return Bun.spawnSync([join(root, "web/node_modules/.bin/tsc"), "-p", config], { stdout: "pipe", stderr: "pipe" });
}

test("accepts decoder, text transformer and compression native contracts", () => {
  const result = check(`
const native = internal.native.streams;
const decoder = native.decoder("utf-8", true, false);
const text: string = native.push(decoder.id, internal.toUint8(new DataView(new ArrayBuffer(3))), false);
native.release(decoder.id);
const streams = internal.require("streams");
const transformer = new streams.TransformStream<unknown, string>({ transform(_chunk, controller) { controller.enqueue(text); } });
const compressed = internal.require("compression_streams").create(streams.TransformStream, streams.ReadableStream, streams.WritableStream);
const bytes: ReadableStream<Uint8Array> = new compressed.CompressionStream("gzip").readable;
const handle = native.webCodec("gzip", false, 4, 1);
const more: boolean = native.webStep(handle, new Uint8Array(), true).more;
void [transformer, bytes, more];`);
  expect(result.stdout.toString()).toBe("");
  expect(result.exitCode).toBe(0);
});

const invalid = [
  'internal.native.streams.decoder(7, false, false);',
  'internal.native.streams.decoder("utf-8", "fatal", false);',
  'internal.native.streams.decoder("utf-8", false);',
  'internal.native.streams.push(1, "bytes", false);',
  'internal.native.streams.release("handle");',
  'const bytes: Uint8Array = internal.native.streams.push(1, new Uint8Array(), true);',
  'new (internal.require("streams").TransformStream)<unknown, string>({ transform(_chunk, controller) { controller.enqueue(new Uint8Array()); } });',
  'internal.native.streams.webStep(1, new Uint8Array(), "finish");',
  'internal.require("compression_streams").create(7);',
  `const streams = internal.require("streams");
const web = internal.require("compression_streams").create(streams.TransformStream, streams.ReadableStream, streams.WritableStream);
new web.CompressionStream();`,
  `const streams = internal.require("streams");
const web = internal.require("compression_streams").create(streams.TransformStream, streams.ReadableStream, streams.WritableStream);
new web.DecompressionStream("gzip").write("x");`,
  `const streams = internal.require("streams");
const web = internal.require("compression_streams").create(streams.TransformStream, streams.ReadableStream, streams.WritableStream);
new web.CompressionStream("gzip").destroy();`,
  'const pair: BunWasm.CompressionStreamPair = new (internal.builtin("node:stream").Transform)("gzip", false);',
  'new (internal.builtin("node:stream").Transform)("gzip", false).readable;',
];
for (const source of invalid) {
  test(`rejects the invalid stream contract ${source}`, () => {
    const result = check(source);
    expect(result.exitCode).not.toBe(0);
    expect(result.stdout.toString()).toContain("error TS");
  });
}

test("host wrapper returns the host text constructors and calls only the compression factory", () => {
  const host = { TextEncoderStream, TextDecoderStream, ReadableStream, TransformStream, WritableStream };
  const calls: unknown[][] = [];
  const output: unknown = runInNewContext(`(${emit("streams")})({
    primordials: { Boolean }, native: { engine: "host" }, require(name) { record(name); return { create(...args) { record(...args); return {}; } }; }
  })`, Object.assign({}, host, { record(...args: unknown[]) { calls.push(args); } }));
  expect(output).toMatchObject(host);
  expect(calls).toEqual([["compression_streams"], [TransformStream, ReadableStream, WritableStream]]);
});

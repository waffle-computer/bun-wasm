import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { runInContext } from "node:vm";
import { prepareSourceRuntime, runOwned, SOURCE_BUILD_HANG_CAP_MS, sourceRuntime } from "./fixtures/stream-consumers-runtime";

const scratch = mkdtempSync(join(process.env.TMPDIR ?? "/work/tmp", "bun-wasm-http2-request-"));
beforeAll(() => {
  prepareSourceRuntime(scratch);
}, SOURCE_BUILD_HANG_CAP_MS);
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
const fixture = join(import.meta.dirname, "../tests/fixtures/http2-request/index.ts");

test("native Bun request compatibility contract", () => {
  const result = runOwned("bun", [fixture]);
  expect(result.stderr).toBe("");
  expect(result.status).toBe(0);
  expect(result.stdout).toBe(readFileSync(join(fixture, "../expected.txt"), "utf8"));
});

test("actual builtin source supplies the request class and stream lifecycle", async () => {
  const source = sourceRuntime(scratch);
  const control = readFileSync(fixture, "utf8")
    .replace('import assert from "node:assert/strict";', 'const assert = require("node:assert/strict");')
    .replace('import http2, { Http2ServerRequest, constants } from "node:http2";', 'const http2 = require("node:http2"); const { Http2ServerRequest, constants } = http2;')
    .replace('import { PassThrough, Readable } from "node:stream";', 'const { PassThrough, Readable } = require("node:stream");');
  const emitted = new Bun.Transpiler({ loader: "ts" }).transformSync(control);
  source.context.require = source.runtime.makeRequire("/entry.ts");
  source.context.console = console;
  await source.run(() => runInContext(`(async () => { ${emitted} })()`, source.context));
});

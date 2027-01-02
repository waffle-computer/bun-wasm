import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { verifyBrowserProgram } from "../../scripts/ci-browser-program.ts";
import { deliveryFixtureSource, writeBrowserDeliveryFixture } from "../../scripts/fixtures/ordinary-web-delivery.ts";
import { CACHE_CONTROL, descriptorSource, publishPrograms, type Store } from "../../scripts/publish-programs.ts";
import { programsOf } from "../../src/install-bun.ts";
import { wasm } from "./guest-receipt-fixture.ts";
import { preparedFixture } from "./prepared-fixture.ts";

const scratch = await mkdtemp(join(tmpdir(), "bun-wasm-publish-test-"));
await writeBrowserDeliveryFixture(scratch);
const program = await verifyBrowserProgram(scratch, deliveryFixtureSource);
await rm(scratch, { recursive: true });

const headers = { "content-type": "application/wasm", "content-encoding": "gzip", "cache-control": CACHE_CONTROL, "access-control-allow-origin": "*" };
const other = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 0, 1, 0]);

function storage(there: Readonly<Record<string, Uint8Array>> = {}, answer = () => new Response(wasm, { headers })) {
  const files = new Map(Object.entries(there));
  const written: string[] = [];
  const store: Store = {
    read: async key => files.get(key) ?? null,
    async write(key, gzip) { written.push(key); files.set(key, gzip); },
    async fetch(url) {
      if (!files.has(new URL(url).pathname.slice(1))) return new Response(null, { status: 404 });
      return answer();
    },
  };
  return { store, files, written };
}

test("publishes each program under its hash, and Bun last", async () => {
  const { store, files, written } = storage();
  const published = await publishPrograms(program, store);
  expect(written.map(key => key.replace(/^[a-f0-9]{64}\//, ""))).toEqual(["bun-pm.wasm.gz", "bun-tools.wasm.gz", "bun-browser.wasm.gz"]);
  for (const bytes of files.values()) expect(new Uint8Array(gunzipSync(bytes))).toEqual(wasm);
  const { sha256 } = preparedFixture(wasm).output;
  expect(published.bun).toEqual({ url: `https://bun-artifacts.shaulavo.dev/${sha256}/bun-browser.wasm.gz`, sha256, bytes: wasm.length, prepared: preparedFixture(wasm) });
  // Again, with everything there.
  expect(await publishPrograms(program, store)).toEqual(published);
  expect(written).toHaveLength(3);
});

test("the package reads what was published", async () => {
  const published = await publishPrograms(program, storage().store);
  expect(programsOf(published)).toEqual({ bun: { source: published.bun }, packageManager: { source: published.packageManager }, tools: { source: published.tools } });
  const text = descriptorSource(published);
  expect(JSON.parse(text.slice(text.indexOf("= {") + 2, text.lastIndexOf(";")))).toEqual(published);
  expect(() => programsOf(null)).toThrow("No programs were published");
});

test("never writes over a file that has other bytes", async () => {
  const { sha256 } = preparedFixture(wasm).output;
  const { store, written } = storage({ [`${sha256}/bun-pm.wasm.gz`]: gzipSync(other) });
  await expect(publishPrograms(program, store)).rejects.toThrow("other bytes than the run");
  expect(written).toEqual([]);
});

test("fails when a page would get something else", async () => {
  for (const name of Object.keys(headers)) {
    await expect(publishPrograms(program, storage({}, () => new Response(wasm, { headers: { ...headers, [name]: "wrong" } })).store)).rejects.toThrow(`has ${name}: wrong`);
  }
  await expect(publishPrograms(program, storage({}, () => new Response(other, { headers })).store)).rejects.toThrow("other bytes than the run");
  await expect(publishPrograms(program, storage({}, () => new Response(null, { status: 503 })).store)).rejects.toThrow("HTTP 503");
});

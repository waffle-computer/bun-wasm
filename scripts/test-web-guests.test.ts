import { quickjsPair } from "../tests/package/quickjs-plan-fixture";
import { fixtureReceipt, wasm } from "../tests/package/guest-receipt-fixture";
import { expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { prepareWebGuestFixtures, webGuestArtifacts, webGuestEngines } from "./test-web-guests";

test("guest groups are explicit, nonempty, unique and reject typos", () => {
  expect(Array.from(webGuestEngines(["quickjs", "browser", "jsc"]), engine => webGuestArtifacts[engine])).toEqual(Object.values(webGuestArtifacts));
  for (const args of [[], ["all"], ["quickjs", "quickjs"], ["jcs"]]) {
    expect(() => webGuestEngines(args)).toThrow();
  }
});

for (const engine of webGuestEngines(["quickjs", "browser", "jsc"])) {
  test(`${engine} fixture preparation rejects absent guests, receipts and malformed receipts`, async () => {
    const directory = mkdtempSync(join(tmpdir(), "bun-wasm-guest-preparation-"));
    try {
      mkdirSync(join(directory, "dist"));
      const path = join(directory, "dist", webGuestArtifacts[engine]);
      await expect(prepareWebGuestFixtures(directory, engine)).rejects.toThrow(`Missing required Web guest fixture: ${path}`);
      writeFileSync(path, "not a guest");
      await expect(prepareWebGuestFixtures(directory, engine)).rejects.toThrow(`Missing required Web guest receipt: ${path}.build.json`);
      writeFileSync(`${path}.build.json`, "{}");
      await expect(prepareWebGuestFixtures(directory, engine)).rejects.toThrow("Invalid guest build receipt");
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });
}

test("preparation rejects missing tools and mismatched or corrupted receipt bytes", async () => {
  const directory = mkdtempSync(join(tmpdir(), "bun-wasm-guest-receipts-"));
  try {
    mkdirSync(join(directory, "dist"));
    const { core: bytes, side } = quickjsPair();
    const receipt = fixtureReceipt(bytes, "quickjs", side);
    const guest = join(directory, "dist/bun.wasm");
    writeFileSync(guest, bytes);
    writeFileSync(join(directory, "dist/quickjs.wasm"), side);
    writeFileSync(`${guest}.build.json`, JSON.stringify(receipt));
    await expect(prepareWebGuestFixtures(directory, "quickjs")).rejects.toThrow("dist/bun-tools.wasm");
    const tools = join(directory, "dist/bun-tools.wasm");
    writeFileSync(tools, wasm);
    writeFileSync(`${tools}.build.json`, JSON.stringify(fixtureReceipt(wasm, "tools")));
    await expect(prepareWebGuestFixtures(directory, "quickjs")).rejects.toThrow("dist/bun-pm.wasm");
    const pm = join(directory, "dist/bun-pm.wasm");
    writeFileSync(pm, wasm);
    writeFileSync(`${pm}.build.json`, JSON.stringify({ ...fixtureReceipt(wasm, "pm"), bunTree: "d".repeat(40) }));
    await expect(prepareWebGuestFixtures(directory, "quickjs")).rejects.toThrow("fixture mismatch: bunTree");
    writeFileSync(tools, "corrupted receipt fixture");
    await expect(prepareWebGuestFixtures(directory, "quickjs")).rejects.toThrow("does not match artifact bytes");
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test("all artifact-backed cases leave the fixture-free Web glob", () => {
  const node = readFileSync(new URL("../web/tests/node-process.test.ts", import.meta.url), "utf8");
  const net = readFileSync(new URL("../web/tests/net.test.ts", import.meta.url), "utf8");
  expect(node).not.toContain("skipIf");
  expect(node).not.toContain("fetch compose");
  expect(net).not.toContain("installHostSlots fills");
  const quickjs = readFileSync(new URL("../web/guest-tests/quickjs.test.ts", import.meta.url), "utf8");
  const browser = readFileSync(new URL("../web/guest-tests/browser.test.ts", import.meta.url), "utf8");
  const compose = readFileSync(new URL("../web/guest-tests/compose.ts", import.meta.url), "utf8");
  expect(quickjs.match(/test\(/g)).toHaveLength(2);
  expect(quickjs).toContain("for (const fallback of [false, true])");
  expect(browser.match(/test\(/g)).toHaveLength(5);
  expect(compose).not.toContain("skipIf");
  expect(compose).toContain("child lint routed");
  expect(compose).toContain('INSTALL_CASES: "aliases"');
});

test("fixture preflight rejects a valid receipt for the wrong requested primary", async () => {
  const directory = mkdtempSync(join(tmpdir(), "bun-wasm-wrong-engine-"));
  try {
    mkdirSync(join(directory, "dist"));
    const { core, side } = quickjsPair();
    const path = join(directory, "dist/bun-browser.wasm");
    writeFileSync(path, core);
    writeFileSync(join(directory, "dist/quickjs.wasm"), side);
    writeFileSync(`${path}.build.json`, JSON.stringify(fixtureReceipt(core, "quickjs", side)));
    await expect(prepareWebGuestFixtures(directory, "browser")).rejects.toThrow("Web guest engine mismatch");
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

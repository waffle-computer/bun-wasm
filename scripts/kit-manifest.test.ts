import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fixtureReceipt, wasm } from "../tests/package/guest-receipt-fixture.ts";
import { guestBuilds, type GuestBuild } from "./guest-source-manifest.ts";
import { checkKit, writeKitManifest } from "./kit-manifest.ts";

const scratch = await mkdtemp(join(tmpdir(), "bun-wasm-kit-manifest-"));
afterAll(() => rm(scratch, { recursive: true, force: true }));

const builds = Object.keys(guestBuilds) as GuestBuild[];
const receiptOf = (kit: string, build: GuestBuild) => join(kit, "guests", `${guestBuilds[build].artifact}.build.json`);
// The sysroot's receipt has the bytes that the receipts of the fixture name.
async function kitNamed(name: string): Promise<string> {
  const kit = join(scratch, name);
  for (const path of ["runtime/package.json", "programs/manifest.json"]) await Bun.write(join(kit, path), path);
  await Bun.write(join(kit, "sysroot/bun-wasm-sysroot.json"), "fixture");
  for (const build of builds) {
    await Bun.write(join(kit, "guests", guestBuilds[build].artifact), wasm);
    await Bun.write(receiptOf(kit, build), JSON.stringify(fixtureReceipt(wasm, build)));
  }
  return kit;
}

test("a kit names its sources and notices a changed, an added and a missing file", async () => {
  const kit = await kitNamed("whole");
  await writeKitManifest(kit, "whole", { kernel: "f".repeat(40) });
  const { sources, files } = await checkKit(kit);
  const { bunHead, sourceManifest } = fixtureReceipt(wasm, "browser");
  expect(sources).toEqual({ kernel: "f".repeat(40), "bun-wasm": sourceManifest.source.head, bun: bunHead });
  expect(Object.keys(files)).toHaveLength(9);

  await writeFile(join(kit, "programs/manifest.json"), "changed");
  await expect(checkKit(kit)).rejects.toThrow("differs from its list in 1 files: programs/manifest.json");
  await writeFile(join(kit, "programs/manifest.json"), "programs/manifest.json");
  await writeFile(join(kit, "programs/added.wasm"), "added");
  await expect(checkKit(kit)).rejects.toThrow("programs/added.wasm");
  await rm(join(kit, "programs/added.wasm"));
  await rm(join(kit, "sysroot/bun-wasm-sysroot.json"));
  await expect(checkKit(kit)).rejects.toThrow("has no sysroot");
});

test("a kit with a link or without a part is refused", async () => {
  const linked = await kitNamed("linked");
  await symlink(join(linked, "runtime/package.json"), join(linked, "sysroot/link"));
  await expect(writeKitManifest(linked, "linked", {})).rejects.toThrow("sysroot/link is a link");
  const partial = await kitNamed("partial");
  await rm(join(partial, "guests"), { recursive: true });
  await expect(writeKitManifest(partial, "partial", {})).rejects.toThrow("has no guests");
});

test("guests of different commits or with another C library than the kit's make no kit", async () => {
  const mixed = await kitNamed("mixed");
  await writeFile(receiptOf(mixed, "pm"), JSON.stringify({ ...fixtureReceipt(wasm, "pm"), bunHead: "9".repeat(40) }));
  await expect(writeKitManifest(mixed, "mixed", {})).rejects.toThrow("different commits of bun");
  const older = await kitNamed("older");
  await writeFile(join(older, "sysroot/bun-wasm-sysroot.json"), "the next library");
  await expect(writeKitManifest(older, "older", {})).rejects.toThrow("another C library");
});

import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkKit, writeKitManifest } from "./kit-manifest.ts";

const scratch = await mkdtemp(join(tmpdir(), "bun-wasm-kit-manifest-"));
afterAll(() => rm(scratch, { recursive: true, force: true }));

async function kitNamed(name: string): Promise<string> {
  const kit = join(scratch, name);
  for (const path of ["runtime/package.json", "sysroot/lib/libc.a", "programs/manifest.json", "guests/bun-browser.wasm"]) await Bun.write(join(kit, path), path);
  return kit;
}

test("a kit names its sources and notices a changed, an added and a missing file", async () => {
  const kit = await kitNamed("whole");
  await writeKitManifest(kit, "whole", { kernel: "a".repeat(40) });
  const { sources, files } = await checkKit(kit);
  expect(sources).toEqual({ kernel: "a".repeat(40) });
  expect(Object.keys(files)).toEqual(["guests/bun-browser.wasm", "programs/manifest.json", "runtime/package.json", "sysroot/lib/libc.a"]);

  await writeFile(join(kit, "guests/bun-browser.wasm"), "changed");
  await expect(checkKit(kit)).rejects.toThrow("differs from its list in 1 files: guests/bun-browser.wasm");
  await writeFile(join(kit, "guests/bun-browser.wasm"), "guests/bun-browser.wasm");
  await writeFile(join(kit, "programs/added.wasm"), "added");
  await expect(checkKit(kit)).rejects.toThrow("programs/added.wasm");
  await rm(join(kit, "programs/added.wasm"));
  await rm(join(kit, "sysroot/lib/libc.a"));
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

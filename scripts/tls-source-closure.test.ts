import { expect, setDefaultTimeout, test } from "bun:test";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { captureSourceManifest, hash } from "./guest-source-manifest.ts";
import { fixtureGit, withReceiptFixture } from "../tests/package/guest-receipt-fixture.ts";

// The receipt fixtures run real git. The limit only catches a hang.
setDefaultTimeout(120_000);

const paths = [
  "crates/bunwasm-crypto-sys/src/tls.rs",
  "crates/bunwasm-glue/Cargo.toml",
  "crates/bunwasm-glue/src/lib.rs",
  "crates/bunwasm-glue/src/extra.rs",
  "crates/bunwasm-runtime/src/lib.rs",
  "crates/bunwasm-runtime/src/tls.rs",
  "crates/bunwasm-runtime/src/tls/bindings.rs",
  "crates/bunwasm-runtime/src/tls/context.rs",
  "crates/bunwasm-runtime/src/tls/driver.rs",
  "crates/bunwasm-runtime/src/tls/owned.rs",
  "crates/bunwasm-runtime/src/tls/slots.rs",
  "crates/bunwasm-runtime/src/tls/tests.rs",
  "crates/bunwasm-runtime/src/tls/trust.rs",
  "crates/bunwasm-runtime/data/tls-roots.der",
  "crates/bunwasm-runtime/data/tls-roots.source.json",
];

async function stageTls(root: string) {
  for (const path of paths) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await copyFile(new URL(`../${path}`, import.meta.url), join(root, path));
  }
  fixtureGit(root, "add", "crates");
  fixtureGit(root, "commit", "-m", "exact TLS source fixture, no compilation");
}

async function assertTlsFiles(manifest: Awaited<ReturnType<typeof captureSourceManifest>>) {
  const files = manifest.groups.find(group => group.name === "repository")?.files;
  expect(files).toBeDefined();
  for (const path of paths) {
    const bytes = await readFile(new URL(`../${path}`, import.meta.url));
    expect(files).toContainEqual({ path, bytes: bytes.byteLength, sha256: hash(bytes) });
  }
}

test("the guest collector binds every actual TLS source, root and provenance byte", async () => {
  await withReceiptFixture(async options => {
    await stageTls(options.repository);
    await assertTlsFiles(await captureSourceManifest(options));
  });
});

test("trust bytes and provenance drift invalidate guest inputs", async () => {
  await withReceiptFixture(async options => {
    await stageTls(options.repository);
    const digest = async () => hash(JSON.stringify((await captureSourceManifest(options)).groups));
    let previous = await digest();
    for (const path of paths.slice(-2)) {
      const file = join(options.repository, path);
      const bytes = await readFile(file);
      bytes[bytes.length - 1] = bytes[bytes.length - 1]! ^ 1;
      await writeFile(file, bytes);
      fixtureGit(options.repository, "add", path);
      fixtureGit(options.repository, "commit", "-m", "change only trust fixture bytes");
      const current = await digest();
      expect(current).not.toBe(previous);
      previous = current;
    }
  });
});

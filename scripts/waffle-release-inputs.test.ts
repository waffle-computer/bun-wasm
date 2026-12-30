import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import release from "./waffle-release-inputs.json";
import { prepareWaffleNativeInputs, prepareWaffleReleaseArchive, waffleNativeInputs, waffleRuntimeName, waffleRuntimePin } from "./waffle-release-inputs";

// Tests here start real processes or browsers. The limit only catches a hang.
setDefaultTimeout(120_000);

const encode = (text: string) => new TextEncoder().encode(text);
const digest = (bytes: Uint8Array) => new Bun.CryptoHasher("sha256").update(bytes).digest("hex");

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "waffle-native-inputs-"));
  const repository = join(root, "repository");
  const installed = join(repository, "node_modules/waffle");
  const directory = join(root, "native");
  const files = {
    "package.json": encode(JSON.stringify({ name: waffleRuntimeName, version: release.version, waffleHostInterface: 1 })),
    "scripts/build-wasi-libc.sh": encode("exact released builder"),
    "scripts/wasi-libc.json": encode("exact released pin of the library"),
  };
  await Bun.write(join(root, "package/package.json"), files["package.json"]);
  const packed = Bun.spawnSync(["tar", "-czf", join(root, "release.tgz"), "-C", root, "package"]);
  expect(packed.exitCode).toBe(0);
  const archive = await Bun.file(join(root, "release.tgz")).bytes();
  const selected = { ...release, hostInterface: 1, sha256: digest(archive), bytes: archive.length, packageManifestSha256: digest(files["package.json"]), files: {
    "scripts/build-wasi-libc.sh": digest(files["scripts/build-wasi-libc.sh"]),
    "scripts/wasi-libc.json": digest(files["scripts/wasi-libc.json"]),
  } };
  await mkdir(join(installed, "scripts"), { recursive: true });
  await mkdir(join(repository, "node_modules/@waffle-os"));
  await symlink(installed, join(repository, "node_modules", waffleRuntimeName));
  await writeFile(join(repository, "package.json"), JSON.stringify({ waffleHostInterface: 1, devDependencies: { [waffleRuntimeName]: selected.version, waffle: waffleRuntimePin } }));
  for (const [path, bytes] of Object.entries(files)) await writeFile(join(installed, path), bytes);
  const downloads = new Map<string, Uint8Array<ArrayBuffer>>([[selected.url, archive]]);
  const requests: string[] = [];
  const download = async (url: string) => {
    requests.push(url);
    const bytes = downloads.get(url);
    return bytes ? new Response(bytes) : new Response(null, { status: 404 });
  };
  return { root, repository, installed, directory, selected, files, downloads, requests, download };
}

test("the installed release is verified and its archive is downloaded once", async () => {
  const f = await fixture();
  try {
    for (let round = 0; round < 2; round++) expect(await prepareWaffleNativeInputs(f.repository, f.directory, f.download, f.selected)).toBe(f.installed);
    expect(f.requests).toEqual([f.selected.url]);
    await writeFile(join(f.directory, "runtime.tgz"), "corrupt cached archive");
    await expect(prepareWaffleNativeInputs(f.repository, f.directory, f.download, f.selected)).rejects.toThrow("checksum mismatch");
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

test("a different archive cannot satisfy the release binding", async () => {
  const f = await fixture();
  try {
    f.downloads.set(f.selected.url, encode("unselected bytes"));
    await expect(prepareWaffleNativeInputs(f.repository, f.directory, f.download, f.selected)).rejects.toThrow("checksum mismatch");
    expect(await Bun.file(join(f.directory, "runtime.tgz")).exists()).toBe(false);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

for (const path of ["scripts/build-wasi-libc.sh", "scripts/wasi-libc.json"]) {
  test(`an unselected dependency or another installed ${path} fails before any download`, async () => {
    const f = await fixture();
    try {
      const manifest = await Bun.file(join(f.repository, "package.json")).text();
      await writeFile(join(f.repository, "package.json"), JSON.stringify({ waffleHostInterface: 1, devDependencies: { waffle: "git+https://github.com/waffle-computer/kernel.git#unselected" } }));
      await expect(prepareWaffleNativeInputs(f.repository, f.directory, f.download, f.selected)).rejects.toThrow("release pin");
      await writeFile(join(f.repository, "package.json"), manifest);
      await writeFile(join(f.installed, path), "different bytes");
      await expect(prepareWaffleNativeInputs(f.repository, f.directory, f.download, f.selected)).rejects.toThrow(`differs from its released source: ${path}`);
      expect(f.requests).toEqual([]);
    } finally { await rm(f.root, { recursive: true, force: true }); }
  });
}

test("archive-only staging rejects a different peer and enforces the release byte count", async () => {
  const f = await fixture();
  try {
    const archive = join(f.root, "archive # with spaces.tgz");
    await expect(prepareWaffleReleaseArchive(waffleRuntimePin + "#different", archive, f.download, f.selected)).rejects.toThrow("release pin");
    expect(f.requests).toEqual([]);
    await expect(prepareWaffleReleaseArchive(waffleRuntimePin, archive, f.download, { ...f.selected, bytes: f.selected.bytes + 1 })).rejects.toThrow("archive size");
    expect(await prepareWaffleReleaseArchive(waffleRuntimePin, archive, f.download, f.selected)).toBe(archive);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

for (const value of [undefined, null, 0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, "1", 2]) {
  test(`native inputs reject runtime host metadata ${JSON.stringify(value)} before downloads`, async () => {
    const f = await fixture();
    try {
      await writeFile(join(f.installed, "package.json"), JSON.stringify({ name: waffleRuntimeName, version: release.version, waffleHostInterface: value }));
      await expect(prepareWaffleNativeInputs(f.repository, f.directory, f.download, f.selected)).rejects.toThrow("waffleHostInterface");
      expect(f.requests).toEqual([]);
    } finally { await rm(f.root, { recursive: true, force: true }); }
  });
}

for (const target of ["Bun", "selection"]) {
  test(`${target} metadata is required before native preparation`, async () => {
    const f = await fixture();
    try {
      if (target === "Bun") await writeFile(join(f.repository, "package.json"), JSON.stringify({ devDependencies: { [waffleRuntimeName]: f.selected.version, waffle: waffleRuntimePin } }));
      const selected = target === "selection" ? { ...f.selected, hostInterface: 0 } : f.selected;
      await expect(prepareWaffleNativeInputs(f.repository, f.directory, f.download, selected)).rejects.toThrow("waffleHostInterface");
      expect(f.requests).toEqual([]);
    } finally { await rm(f.root, { recursive: true, force: true }); }
  });
}

for (const value of [undefined, 0, 1.5, "1", 2]) {
  test(`checksum-admitted archive still rejects host metadata ${JSON.stringify(value)}`, async () => {
    const f = await fixture();
    try {
      await Bun.write(join(f.root, "package/package.json"), JSON.stringify({ name: waffleRuntimeName, version: release.version, waffleHostInterface: value }));
      const packed = Bun.spawnSync(["tar", "-czf", join(f.root, "changed.tgz"), "-C", f.root, "package"]);
      expect(packed.exitCode).toBe(0);
      const archive = await Bun.file(join(f.root, "changed.tgz")).bytes();
      f.downloads.set(f.selected.url, archive);
      const selected = { ...f.selected, bytes: archive.length, sha256: digest(archive) };
      await expect(prepareWaffleReleaseArchive(waffleRuntimePin, join(f.root, "checked.tgz"), f.download, selected)).rejects.toThrow("waffleHostInterface");
    } finally { await rm(f.root, { recursive: true, force: true }); }
  });
}

test("every package pins the recorded runtime and leaves its place in an app to the app", async () => {
  const root = join(import.meta.dir, "..");
  const metadata = await Bun.file(join(root, "package.json")).json();
  expect(metadata.peerDependencies).toEqual({ waffle: "*" });
  expect(metadata.devDependencies.waffle).toBe(waffleRuntimePin);
  expect(metadata.devDependencies[waffleRuntimeName]).toBe(release.version);
  for (const scope of ["web", "sandbox"]) {
    const consumer = await Bun.file(join(root, scope, "package.json")).json();
    expect(consumer.dependencies.waffle).toBe(waffleRuntimePin);
    expect(consumer.dependencies[waffleRuntimeName]).toBe(release.version);
  }
});

test("a local kit is taken without a release, but only with Bun's own host interface", async () => {
  const f = await fixture();
  const previous = process.env.BUN_WASM_KIT;
  try {
    process.env.BUN_WASM_KIT = join(f.root, "kit");
    const manifest = join(f.root, "kit/runtime/package.json");
    await Bun.write(manifest, JSON.stringify({ name: waffleRuntimeName, version: "0.0.0", waffleHostInterface: 1 }));
    expect(await waffleNativeInputs(f.repository)).toBe(join(f.root, "kit/runtime"));
    await Bun.write(manifest, JSON.stringify({ name: waffleRuntimeName, version: "0.0.0", waffleHostInterface: 2 }));
    await expect(waffleNativeInputs(f.repository)).rejects.toThrow("waffleHostInterface 1 does not match runtime 2");
  } finally {
    if (previous === undefined) delete process.env.BUN_WASM_KIT; else process.env.BUN_WASM_KIT = previous;
    await rm(f.root, { recursive: true, force: true });
  }
});

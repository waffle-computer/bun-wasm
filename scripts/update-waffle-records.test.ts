import { expect, setDefaultTimeout, test } from "bun:test";
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import record from "./waffle-release-inputs.json";
import { waffleRuntimePin } from "./waffle-release-inputs";

// Tests here start real processes or browsers. The limit only catches a hang.
setDefaultTimeout(120_000);

const updater = join(import.meta.dir, "../.github/scripts/update-waffle-records.sh");
const encode = (text: string) => new TextEncoder().encode(text);
const digest = (bytes: Uint8Array) => new Bun.CryptoHasher("sha256").update(bytes).digest("hex");

// Network commands answer from a route table, so the real updater runs offline.
const fakeCurl = `#!/usr/bin/env bash
set -euo pipefail
while [[ $# -gt 0 ]]; do
  case "$1" in
    -o) out=$2; shift 2 ;;
    --max-time) shift 2 ;;
    -*) shift ;;
    *) url=$1; shift ;;
  esac
done
source=$(awk -F '\\t' -v url="$url" '$1 == url { print $2 }' "$FIXTURE_ROOT/routes")
[[ -n "$source" ]] || { echo "unrouted $url" >&2; exit 22; }
cp "$source" "$out"
`;
// Tags answer from a table, so each release resolves to its own commit as on GitHub.
const fakeGit = `#!/usr/bin/env bash
set -euo pipefail
[[ "$1" == ls-remote ]] || { echo "unexpected git $*" >&2; exit 2; }
tag=\${3#refs/tags/}
revision=$(awk -F '\\t' -v tag="$tag" '$1 == tag { print $2 }' "$FIXTURE_ROOT/tags")
[[ -n "$revision" ]] || { echo "unknown tag $tag" >&2; exit 2; }
printf '%s\\trefs/tags/%s\\n' "$revision" "$tag"
`;

const matching: unknown = record.hostInterface;
const contents = {
  "scripts/build-wasi-libc.sh": encode("exact released builder"),
  "scripts/wasi-libc.json": encode('{"commit":"exact released library"}'),
};
type NativeFile = keyof typeof contents;

async function packRuntime(root: string, manifest: Uint8Array): Promise<Uint8Array> {
  for (const [file, bytes] of Object.entries({ ...contents, "package.json": manifest })) await Bun.write(join(root, "runtime/package", file), bytes);
  const archive = join(root, "runtime.tgz");
  const packed = Bun.spawnSync(["tar", "-czf", archive, "-C", join(root, "runtime"), "package"]);
  expect(packed.exitCode).toBe(0);
  return Bun.file(archive).bytes();
}

async function fixture(hostInterface: unknown, tagged: object = {}) {
  const root = await mkdtemp(join(tmpdir(), "waffle-records-"));
  const repository = join(root, "repository");
  for (const folder of ["repository/scripts", "bin", "served"]) await mkdir(join(root, folder), { recursive: true });
  const routes: string[] = [];
  const serve = async (url: string, bytes: Uint8Array): Promise<string> => {
    const path = join(root, "served", String(routes.length));
    await writeFile(path, bytes);
    routes.push(`${url}\t${path}`);
    return path;
  };
  const metadata = { name: "@waffle-os/runtime", version: record.version, waffleHostInterface: hostInterface };
  const manifest = encode(JSON.stringify(metadata));
  const runtime = await packRuntime(root, manifest);
  await serve(record.url, runtime);
  const integrity = `sha512-${new Bun.CryptoHasher("sha512").update(runtime).digest("base64")}`;
  const npmMetadata = await serve(`https://registry.npmjs.org/@waffle-os%2fruntime/${record.version}`, encode(JSON.stringify({
    name: "@waffle-os/runtime", version: record.version, gitHead: record.sourceCommit, dist: { tarball: record.url, integrity },
  })));
  const sources = new Map<NativeFile, string>();
  for (const file of Object.keys(contents) as NativeFile[]) {
    const url = `https://raw.githubusercontent.com/waffle-computer/kernel/${record.sourceCommit}/packages/waffle/${file}`;
    sources.set(file, await serve(url, contents[file]));
  }
  await serve(`https://raw.githubusercontent.com/waffle-computer/kernel/${record.sourceCommit}/packages/waffle/package.json`,
    encode(JSON.stringify({ ...metadata, waffleHostInterface: record.hostInterface, ...tagged }, null, 2)));
  await writeFile(join(root, "tags"), `@waffle-os/runtime@${record.version}\t${record.sourceCommit}\n`);
  await writeFile(join(root, "routes"), `${routes.join("\n")}\n`);
  await writeFile(join(root, "bin/curl"), fakeCurl);
  await writeFile(join(root, "bin/git"), fakeGit);
  await chmod(join(root, "bin/curl"), 0o755);
  await chmod(join(root, "bin/git"), 0o755);
  await writeFile(join(repository, "package.json"), JSON.stringify({
    waffleHostInterface: record.hostInterface,
    devDependencies: { waffle: waffleRuntimePin, "@waffle-os/runtime": record.version },
  }));
  const before = JSON.stringify(record, null, 2);
  await writeFile(join(repository, "scripts/waffle-release-inputs.json"), before);
  return { root, repository, before, runtime, manifest, npmMetadata, sources };
}

function runUpdater(root: string, repository: string) {
  return Bun.spawnSync(["bash", updater], {
    cwd: repository,
    env: { ...process.env, PATH: `${join(root, "bin")}:${process.env.PATH}`, RUNNER_TEMP: root, FIXTURE_ROOT: root },
    stdout: "pipe",
    stderr: "pipe",
  });
}

const recordText = (repository: string) => readFile(join(repository, "scripts/waffle-release-inputs.json"), "utf8");

test("every update records the runtime's archive, its source and what installs the C library", async () => {
  const f = await fixture(matching);
  try {
    for (let round = 0; round < 2; round++) {
      const result = runUpdater(f.root, f.repository);
      expect(result.stderr.toString()).toBe("");
      expect(result.exitCode).toBe(0);
      expect(JSON.parse(await recordText(f.repository))).toEqual({
        hostInterface: record.hostInterface, url: record.url, version: record.version, sourceCommit: record.sourceCommit,
        sha256: digest(f.runtime), bytes: f.runtime.length, packageManifestSha256: digest(f.manifest),
        files: Object.fromEntries(Object.entries(contents).map(([file, bytes]) => [file, digest(bytes)])),
      });
    }
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

for (const value of [undefined, null, record.hostInterface - 1, record.hostInterface + 1, String(record.hostInterface)]) {
  test(`the runtime's host interface ${JSON.stringify(value)} leaves the record untouched`, async () => {
    const f = await fixture(value);
    try {
      const result = runUpdater(f.root, f.repository);
      expect(result.exitCode).not.toBe(0);
      expect(result.stderr.toString()).toContain("host interface");
      expect(await recordText(f.repository)).toBe(f.before);
    } finally { await rm(f.root, { recursive: true, force: true }); }
  });
}

for (const [tagged, message] of [
  [{ waffleHostInterface: record.hostInterface + 1 }, "Runtime source host interface"],
  [{ name: "@waffle-os/relay" }, "Runtime source name or version"],
  [{ version: "0.0.1" }, "Runtime source name or version"],
] as const) {
  test(`a tagged source with ${JSON.stringify(tagged)} leaves the record untouched`, async () => {
    const f = await fixture(matching, tagged);
    try {
      const result = runUpdater(f.root, f.repository);
      expect(result.exitCode).not.toBe(0);
      expect(result.stderr.toString()).toContain(message);
      expect(await recordText(f.repository)).toBe(f.before);
    } finally { await rm(f.root, { recursive: true, force: true }); }
  });
}

for (const file of Object.keys(contents) as NativeFile[]) {
  test(`the updater rejects ${file} when its source differs from the runtime archive`, async () => {
    const f = await fixture(matching);
    try {
      await writeFile(f.sources.get(file)!, "different source");
      const result = runUpdater(f.root, f.repository);
      expect(result.exitCode).not.toBe(0);
      expect(result.stderr.toString()).toContain("Runtime archive differs from its tagged source");
      expect(await recordText(f.repository)).toBe(f.before);
    } finally { await rm(f.root, { recursive: true, force: true }); }
  });
}

test("the updater refuses an npm runtime archive URL outside the canonical registry", async () => {
  const f = await fixture(matching);
  try {
    const original = await readFile(f.npmMetadata, "utf8");
    await writeFile(f.npmMetadata, original.replace("registry.npmjs.org", "example.invalid"));
    const result = runUpdater(f.root, f.repository);
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr.toString()).toContain("Registry metadata does not match");
    expect(await recordText(f.repository)).toBe(f.before);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});


test("a partial final write preserves the complete record and removes its sibling stage", async () => {
  const f = await fixture(matching);
  try {
    await writeFile(join(f.root, "bin/cat"), '#!/usr/bin/env bash\nprintf copied > "$FIXTURE_ROOT/final-copy"\nhead -c 32 "$1"\nexit 1\n');
    await chmod(join(f.root, "bin/cat"), 0o755);
    expect(runUpdater(f.root, f.repository).exitCode).not.toBe(0);
    expect(await readFile(join(f.root, "final-copy"), "utf8")).toBe("copied");
    expect(await recordText(f.repository)).toBe(f.before);
    const files = await readdir(join(f.repository, "scripts"));
    expect(files).toEqual(["waffle-release-inputs.json"]);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

test("atomic record replacement preserves the existing file mode", async () => {
  const f = await fixture(matching);
  try {
    const path = join(f.repository, "scripts/waffle-release-inputs.json");
    await chmod(path, 0o640);
    expect(runUpdater(f.root, f.repository).exitCode).toBe(0);
    expect((await stat(path)).mode & 0o777).toBe(0o640);
    expect(await recordText(f.repository)).not.toBe(f.before);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

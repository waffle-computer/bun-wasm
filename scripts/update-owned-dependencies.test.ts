import { expect, setDefaultTimeout, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { updateReleaseLock, verifyUnrelatedPackages } from "./ci-update-lock";

// Tests here start real processes or browsers. The limit only catches a hang.
setDefaultTimeout(120_000);

const repoRoot = join(import.meta.dir, "..");
const updater = join(repoRoot, ".github/scripts/update-owned-dependencies.sh");
const checkManifests = join(repoRoot, ".github/scripts/check-manifests.sh");
const checkUpdatePaths = join(repoRoot, ".github/scripts/check-update-paths.sh");
const waffleDownload = "https://github.com/waffle-computer/kernel/releases/download";

function makeTgz(files: Record<string, string>): Uint8Array {
  const dir = mkdtempSync(join(tmpdir(), "bun-wasm-tgz-"));
  try {
    const pkgDir = join(dir, "package");
    mkdirSync(pkgDir, { recursive: true });
    for (const [name, content] of Object.entries(files)) {
      mkdirSync(join(pkgDir, name, ".."), { recursive: true });
      writeFileSync(join(pkgDir, name), content);
    }
    const out = join(dir, "archive.tgz");
    execFileSync("tar", ["-czf", out, "-C", dir, "package"]);
    return new Uint8Array(readFileSync(out));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function sha512Sri(bytes: Uint8Array): string {
  return `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
}

function manifests(runtime: string) {
  const waffle = `npm:@waffle-os/runtime@${runtime}`;
  return {
    "package.json": { devDependencies: { "@waffle-os/runtime": runtime, waffle }, peerDependencies: { waffle: "*" } },
    "web/package.json": { dependencies: { "@waffle-os/runtime": runtime, waffle, "@xterm/xterm": "^6.0.0" } },
    "sandbox/package.json": { dependencies: { "@waffle-os/runtime": runtime, waffle } },
  };
}

async function writeTree(root: string, files: Readonly<Record<string, string>>) {
  for (const [file, text] of Object.entries(files)) {
    await mkdir(join(root, file, ".."), { recursive: true });
    await writeFile(join(root, file), text);
  }
}

const jsonFiles = (files: Readonly<Record<string, unknown>>) =>
  Object.fromEntries(Object.entries(files).map(([file, value]) => [file, `${JSON.stringify(value, null, 2)}\n`]));

test("an update moves every pin of the runtime and changes nothing else", async () => {
  const root = await mkdtemp(join(tmpdir(), "bun-wasm-owned-update-"));
  try {
    const repository = join(root, "repository");
    await writeTree(repository, {
      ...jsonFiles(manifests("0.0.147")),
      ".github/scripts/update-waffle-records.sh": "exit 0\n",
      "scripts/ci-update-lock.ts": "export {};\n",
    });
    // The checks below compare with a commit.
    execFileSync("git", ["init", "-b", "main", repository]);
    execFileSync("git", ["-C", repository, "config", "user.name", "Test"]);
    execFileSync("git", ["-C", repository, "config", "user.email", "test@example.invalid"]);
    execFileSync("git", ["-C", repository, "add", "."]);
    execFileSync("git", ["-C", repository, "commit", "-m", "base"]);
    await writeTree(root, { "bin/npm": `#!/usr/bin/env bash
[[ "$*" == "view --registry=https://registry.npmjs.org/ @waffle-os/runtime dist-tags.latest" ]] && echo 0.0.148
` });
    await chmod(join(root, "bin/npm"), 0o755);

    const env = { ...process.env, PATH: `${join(root, "bin")}:${process.env.PATH}` };
    for (const script of [updater, checkManifests, checkUpdatePaths]) {
      const result = Bun.spawnSync(["bash", script], { cwd: repository, env, stdout: "pipe", stderr: "pipe" });
      expect(result.stderr.toString()).toBe("");
      expect(result.exitCode).toBe(0);
    }
    for (const [file, text] of Object.entries(jsonFiles(manifests("0.0.148")))) expect(await readFile(join(repository, file), "utf8")).toBe(text);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("verifyUnrelatedPackages authorizes hoisted-to-nested split + root-slot peer rebinding and rejects nested peer spoofing", () => {
  const shellUrl = `${waffleDownload}/shell-v0.0.114/shell-0.0.114.tgz`;
  const base23Url = `${waffleDownload}/programs-v0.0.23/waffle-base-0.0.23.tgz`;
  const base24Url = `${waffleDownload}/programs-v0.0.24/waffle-base-0.0.24.tgz`;
  const core23Url = `${waffleDownload}/programs-v0.0.23/waffle-coreutils-0.0.23.tgz`;
  const core24Url = `${waffleDownload}/programs-v0.0.24/waffle-coreutils-0.0.24.tgz`;

  const oldManifest = {
    dependencies: {
      "shell": shellUrl,
      "waffle-base": base23Url,
      waffle: "npm:@waffle-os/runtime@0.0.147",
    },
  };
  const newManifest = {
    dependencies: {
      "shell": shellUrl,
      "waffle-base": base24Url,
      waffle: "npm:@waffle-os/runtime@0.0.148",
    },
  };

  const beforeLock = {
    workspaces: {
      "": {
        dependencies: oldManifest.dependencies,
      },
    },
    packages: {
      "shell": [`shell@${shellUrl}`, { dependencies: { "waffle-base": base23Url } }, "sha512-shell114"],
      "waffle-base": [
        `waffle-base@${base23Url}`,
        { dependencies: { "waffle-coreutils": core23Url }, peerDependencies: { waffle: "*" } },
        "sha512-base23",
      ],
      "waffle-coreutils": [`waffle-coreutils@${core23Url}`, {}, "sha512-core23"],
      waffle: ["@waffle-os/runtime@0.0.147", "", {}, "sha512-waffle147"],
    },
  };

  // Valid split: direct waffle-base advances to 0.0.24, root waffle advances to 0.0.148,
  // shell retains 0.0.23 via verbatim relocated nested slots, and peer waffle rebinds to root slot.
  const validAfterLock = {
    workspaces: {
      "": {
        dependencies: newManifest.dependencies,
      },
    },
    packages: {
      "shell": [`shell@${shellUrl}`, { dependencies: { "waffle-base": base23Url } }, "sha512-shell114"],
      "shell/waffle-base": [
        `waffle-base@${base23Url}`,
        { dependencies: { "waffle-coreutils": core23Url }, peerDependencies: { waffle: "*" } },
        "sha512-base23",
      ],
      "shell/waffle-coreutils": [`waffle-coreutils@${core23Url}`, {}, "sha512-core23"],
      "waffle-base": [
        `waffle-base@${base24Url}`,
        { dependencies: { "waffle-coreutils": core24Url }, peerDependencies: { waffle: "*" } },
        "sha512-base24",
      ],
      "waffle-coreutils": [`waffle-coreutils@${core24Url}`, {}, "sha512-core24"],
      waffle: ["@waffle-os/runtime@0.0.148", "", {}, "sha512-waffle148"],
    },
  };

  const staged = new Map([
    [base24Url, { kind: "release" as const, manifest: {}, integrity: "sha512-base24", archive: "" }],
    [core24Url, { kind: "release" as const, manifest: {}, integrity: "sha512-core24", archive: "" }],
  ]);

  const locations = new Map([
    [base24Url, "file:/staged/base24.tgz"],
    [core24Url, "file:/staged/core24.tgz"],
  ]);

  expect(() =>
    verifyUnrelatedPackages(
      JSON.stringify(beforeLock),
      JSON.stringify(validAfterLock),
      locations,
      staged,
      newManifest,
    ),
  ).not.toThrow();

  // Negative nested-peer fixture: inject a same-version nested slot `shell/waffle-base/waffle`
  // with altered integrity/metadata so the unchanged peer edge resolves to a nested slot instead of root `waffle`.
  const spoofedPeerLock = {
    ...validAfterLock,
    packages: {
      ...validAfterLock.packages,
      "shell/waffle-base/waffle": ["@waffle-os/runtime@0.0.148", "", {}, "sha512-SPOOFED"],
    },
  };

  expect(() =>
    verifyUnrelatedPackages(
      JSON.stringify(beforeLock),
      JSON.stringify(spoofedPeerLock),
      locations,
      staged,
      newManifest,
    ),
  ).toThrow(/unrelated peer provider/i);
});

test("verifyUnrelatedPackages sees devDependencies pin updates even when peerDependencies keeps a wildcard", () => {
  const beforeLock = {
    workspaces: {
      "": {
        devDependencies: { waffle: "npm:@waffle-os/runtime@0.0.150" },
        peerDependencies: { waffle: "*" },
      },
    },
    packages: {
      waffle: ["@waffle-os/runtime@0.0.150", "", {}, "sha512-waffle150"],
    },
  };
  const newManifest = {
    devDependencies: { waffle: "npm:@waffle-os/runtime@0.0.152" },
    peerDependencies: { waffle: "*" },
  };
  const afterLock = {
    workspaces: {
      "": newManifest,
    },
    packages: {
      waffle: ["@waffle-os/runtime@0.0.152", "", {}, "sha512-waffle152"],
    },
  };

  expect(() =>
    verifyUnrelatedPackages(
      JSON.stringify(beforeLock),
      JSON.stringify(afterLock),
      new Map(),
      new Map(),
      newManifest,
    ),
  ).not.toThrow();
});

test("updateReleaseLock fails with Locked release integrity mismatch on tampered unchanged release archive", async () => {
  const root = await mkdtemp(join(tmpdir(), "bun-wasm-lock-tamper-"));
  try {
    const shellUrl = `${waffleDownload}/shell-v0.0.114/shell-0.0.114.tgz`;
    const originalArchive = makeTgz({ "package.json": JSON.stringify({ name: "shell", version: "0.0.114" }) });
    const tamperedArchive = makeTgz({
      "package.json": JSON.stringify({ name: "shell", version: "0.0.114", description: "tampered" }),
    });
    const originalLock = `${JSON.stringify({
      lockfileVersion: 1,
      workspaces: { "": { dependencies: { "shell": shellUrl } } },
      packages: { "shell": [`shell@${shellUrl}`, {}, sha512Sri(originalArchive)] },
    }, null, 2)}\n`;

    await writeTree(root, {
      "package.json": `${JSON.stringify({ name: "fixture", dependencies: { "shell": shellUrl } }, null, 2)}\n`,
      "bun.lock": originalLock,
    });

    await expect(
      updateReleaseLock(root, async (url) => {
        if (url === shellUrl) return new Response(Buffer.from(tamperedArchive), { status: 200 });
        return new Response("Not found", { status: 404 });
      }),
    ).rejects.toThrow("Locked release integrity mismatch");

    expect(await readFile(join(root, "bun.lock"), "utf8")).toBe(originalLock);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

import { artifactIdentity } from "../../scripts/guest-build-receipt";
import { chmod, copyFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { guestBuilds, hash, type GuestBuild, type SourceOptions } from "../../scripts/guest-source-manifest.ts";
import type { GuestBuildReceipt } from "../../scripts/guest-build-receipt.ts";
import waffleRelease from "../../scripts/waffle-release-inputs.json";

const receiptCliSources = ["guest-build-receipt.ts", "guest-source-manifest.ts", "wasm-memory.ts", "wasm-sections.ts", "waffle-release-inputs.ts", "waffle-release-inputs.json", "ci-release-download.ts", "rustc-cache.sh", "wasm-name-sections.ts"];

export const wasm = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]);
export function fixtureReceipt(bytes: Uint8Array, build: GuestBuild): GuestBuildReceipt {
  const groupNames = ["repository", "bun", "waffle-libc", "sysroot", "sdk", "rust-target", "boringssl"];
  if (build === "tools") groupNames.push("yarr-prebuild");
  const sourceManifest = {
    schema: 1, build, source: { head: "d".repeat(40), tree: "e".repeat(40) },
    groups: groupNames.map(name => ({ name, files: [{ path: name === "sysroot" ? "bun-wasm-sysroot.json" : "fixture.txt", sha256: hash("fixture"), bytes: 7 }] })),
    tools: ["rustc", "cargo", "bun", "node", "rust-lld", "clang", "clang++", "llvm-ar", "wasm-ld", "cmake", "ninja", "wasm-opt"].map(name => ({ name, path: `/fixture/${name}`, sha256: hash(name), version: "fixture only" })),
    omissions: ["Synthetic receipt for tiny utility tests, not build or publication evidence."],
  } satisfies GuestBuildReceipt["sourceManifest"];
  const inputs = { bunHead: "a".repeat(40), bunTree: "b".repeat(40), sysrootReceiptSha256: hash("fixture"), sourceManifest, sourceManifestSha256: hash(JSON.stringify(sourceManifest)) };
  return { ...inputs, artifact: artifactIdentity(bytes) };
}

export function fixtureGit(root: string, ...args: string[]): string {
  const result = Bun.spawnSync(["git", "-C", root].concat(args), { stdin: "ignore" });
  if (result.exitCode !== 0) throw new Error(`Fixture git failed with status ${result.exitCode}: ${args.join(" ")}\n${result.stderr.toString()}`, { cause: result });
  return result.stdout.toString().trim();
}

async function put(root: string, path: string, text = "fixture\n") {
  const file = join(root, path);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, text);
}

function init(root: string) {
  fixtureGit(root, "init", "-b", "fixture");
  fixtureGit(root, "config", "user.name", "Guest receipt fixture");
  fixtureGit(root, "config", "user.email", "fixture@example.invalid");
}

export async function withReceiptFixture<T>(run: (options: SourceOptions, artifact: string) => Promise<T>): Promise<T> {
  const root = await mkdtemp(join(process.env.TMPDIR ?? tmpdir(), "bun-wasm-guest-receipt-"));
  try {
    const vendor = join(root, "vendor/bun");
    await mkdir(vendor, { recursive: true });
    init(vendor);
    await put(vendor, ".gitignore", "build/\nvendor/\n");
    for (const path of ["src/input.rs", "Cargo.toml", "Cargo.lock", "build/debug/codegen/build_options.rs", "vendor/lolhtml/src/lib.rs", "vendor/rust-argon2/src/lib.rs", "package.json"]) await put(vendor, path);
    fixtureGit(vendor, "add", ".");
    fixtureGit(vendor, "commit", "-m", "pinned imported source");
    const script = await readFile(new URL("../../scripts/sync-bun.sh", import.meta.url), "utf8");
    await put(root, "scripts/sync-bun.sh", script.replace(/^BUN_COMMIT=.*$/m, `BUN_COMMIT=${fixtureGit(vendor, "rev-parse", "HEAD")}`));
    await put(root, "env.sh", `export TMPDIR=${JSON.stringify(root)}\n`);
    await put(root, ".gitignore", "vendor/\nsysroot/\nsdk/\nwaffle/\nrustlib/\nfake-tool\ndist/\nprivate/\nyarr-build/\n");
    await put(root, "crates/fixture/src/lib.rs");
    await put(root, "patches/bun/fixture.config");
    await put(root, "Cargo.lock", "version = 4\n");
    init(root);
    fixtureGit(root, "add", ".");
    fixtureGit(root, "commit", "-m", "pinned repository source");
    for (const path of ["sysroot/bun-wasm-sysroot.json", "sysroot/include/stdio.h", "sysroot/lib/wasm32-wasip1/libc.a", "sdk/VERSION", "sdk/lib/clang/builtins.a", "rustlib/libstd.rlib", "waffle/package.json", "waffle/scripts/build-wasi-libc.sh", "waffle/patches/wasi-libc/preopen-scan.patch", "waffle/patches/wasi-libc/command-cwd-startup.patch", "private/secret.txt"]) await put(root, path);
    await put(root, "sysroot/bun-wasm-sysroot.json", JSON.stringify({ builderSha256: hash("fixture\n"), patchSha256: hash("fixture\n"), commandCwdPatchSha256: hash("fixture\n"), libcSha256: hash("fixture\n"), sdkVersion: "fixture\n" }));
    for (const path of ["CMakeLists.txt", "cmake/input.cmake", "include/openssl/evp.h", "crypto/input.c", "ssl/handshake.cc", "gen/sources.cmake", "third_party/input.h", "util/input.c", "decrepit/cfb/cfb.cc", "decrepit/blowfish/blowfish.cc", "decrepit/macros.h"]) await put(root, `vendor/boringssl/${path}`);
    await put(root, "fake-tool", "#!/bin/sh\nprintf 'fixture tool 1\\n'\n");
    await chmod(join(root, "fake-tool"), 0o700);
    for (const path of ["build/yarr/.bunwasm-inputs", "build/yarr/compile_commands.json", "inputs/wasi.cmake", "build/yarr/lib/libWTF.a", "build/yarr/lib/libbmalloc.a", "icu/prefix/lib/libicuuc.a", "icu/prefix/lib/libicui18n.a", "icu/prefix/lib/libicudata.a", "webkit/Source/JavaScriptCore/yarr/YarrPattern.cpp", "webkit/Source/JavaScriptCore/runtime/OptionsList.h", "build/yarr/JavaScriptCore/DerivedSources/yarr/YarrCanonicalizeUnicode.cpp", "build/yarr/JavaScriptCore/DerivedSources/yarr/RegExpJitTables.h", "build/yarr/JavaScriptCore/DerivedSources/yarr/UnicodePatternTables.h", "build/yarr/JavaScriptCore/PrivateHeaders/JavaScriptCore/JSCWebPreferenceOptions.h"]) await put(root, `yarr-build/${path}`);
    const artifact = join(root, "dist", guestBuilds.browser.artifact);
    await put(root, "dist/bun-browser.wasm", "");
    await writeFile(artifact, wasm);
    const tools = Object.fromEntries(["rustc", "cargo", "bun", "node", "rust-lld", "clang", "clang++", "llvm-ar", "wasm-ld", "cmake", "ninja", "wasm-opt"].map(name => [name, join(root, "fake-tool")]));
    return await run({ repository: root, sysroot: join(root, "sysroot"), sdk: join(root, "sdk"), waffle: join(root, "waffle"), boringssl: join(root, "vendor/boringssl"), rustTargetLib: join(root, "rustlib"), tools, build: "browser", yarrBuild: join(root, "yarr-build") }, artifact);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

async function executable(path: string, source: string) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `#!/bin/sh\n${source}\n`);
  await chmod(path, 0o700);
}


type CliFixture = { root: string; artifact: string; cli: string; env: NodeJS.ProcessEnv; node: string; rustc: string; linker: string };
export async function withCliReceiptFixture<T>(action: (fixture: CliFixture) => Promise<T>): Promise<T> {
  return withReceiptFixture(async (options, artifact) => {
    const root = options.repository;
    await mkdir(join(root, "scripts/src"), { recursive: true });
    for (const name of receiptCliSources) await copyFile(new URL(`../../scripts/${name}`, import.meta.url), join(root, "scripts", name));
    await writeFile(join(root, ".gitignore"), (await readFile(join(root, ".gitignore"), "utf8")) + "node_modules/\nnative-tools/\n");
    fixtureGit(root, "add", "scripts", "crates", ".gitignore");
    fixtureGit(root, "commit", "-m", "synthetic CLI probes, no compilation");
    const bin = join(options.sdk, "bin");
    const rustc = join(root, "private/toolchain/bin/rustc");
    const linker = join(root, "private/toolchain/lib/rustlib/fixture-host/bin/rust-lld");
    const node = join(root, "private/node/bin/node");
    await executable(rustc, `case "$2" in\n target-libdir) echo ${JSON.stringify(options.rustTargetLib)};;\n sysroot) echo ${JSON.stringify(join(root, "private/toolchain"))};;\n *) printf 'fixture rustc 1\\nhost: fixture-host\\n';;\nesac`);
    await executable(linker, "echo 'fixture rust-lld 1'");
    await executable(node, `if [ "$1" = "-p" ]; then echo ${JSON.stringify(node)}; else echo 'fixture node 1'; fi`);
    await executable(join(bin, "rustup"), `if [ "$2" = rustc ]; then echo ${JSON.stringify(rustc)}; else echo ${JSON.stringify(join(root, "fake-tool"))}; fi`);
    await executable(join(bin, "node"), `exec ${JSON.stringify(node)} "$@"`);
    for (const name of ["cargo", "clang", "clang++", "llvm-ar", "wasm-ld", "cmake", "ninja", "wasm-opt"]) await symlink(join(root, "fake-tool"), join(bin, name));
    const validator = join(root, "private/validate-wasm.ts");
    await writeFile(validator, `const [command, path, ...rest] = process.argv.slice(2);
if (command === "--version" && !path) console.log("fixture Wasm validator 1");
else if (command === "validate" && path && rest.length === 0) {
  if (!WebAssembly.validate(await Bun.file(path).bytes())) { console.error("Invalid fixture Wasm"); process.exitCode = 1; }
} else throw new Error("Expected validate FILE");
`);
    const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
    await executable(join(bin, "wasm-tools"), `exec ${quote(process.execPath)} ${quote(validator)} "$@"`);
    await mkdir(join(root, "node_modules"));
    await symlink(options.waffle, join(root, "node_modules/waffle"));
    const nativeTools = join(root, "native-tools");
    const nativeWaffle = join(nativeTools, "waffle-native", waffleRelease.sourceCommit, waffleRelease.packagePath);
    for (const path of Object.keys(waffleRelease.files)) {
      await mkdir(dirname(join(nativeWaffle, path)), { recursive: true });
      await copyFile(join(options.waffle, path), join(nativeWaffle, path));
    }
    const env: NodeJS.ProcessEnv = { ...process.env, PATH: `${bin}:${process.env.PATH}`, BUN_WASM_SYSROOT: options.sysroot, WASM_TOOLS: nativeTools, WASI_SDK_PATH: options.sdk, WASI_SDK: options.sdk };
    for (const name of ["GUEST_CARGO", "BUN_CODEGEN_DIR", "BUNWASM_JS_OVERRIDE_DIR", "RUSTC", "RUSTC_WRAPPER", "RUSTC_WORKSPACE_WRAPPER", "CARGO_TARGET_WASM32_WASIP1_LINKER"]) delete env[name];
    return await action({ root, artifact, cli: join(root, "scripts/guest-build-receipt.ts"), env, node, rustc, linker });
  });
}

export function receiptCli(fixture: CliFixture, ...args: string[]) {
  return Bun.spawnSync([process.execPath, fixture.cli].concat(args), { cwd: fixture.root, env: fixture.env });
}

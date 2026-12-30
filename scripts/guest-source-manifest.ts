import { realpathSync } from "node:fs";
import { lstat, readdir, readFile, readlink, realpath } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { waffleNativeDirectory } from "./waffle-release-inputs";

export const guestBuilds = {
  browser: { artifact: "bun-browser.wasm" },
  tools: { artifact: "bun-tools.wasm" },
  pm: { artifact: "bun-pm.wasm" },
} as const;
export type GuestBuild = keyof typeof guestBuilds;
export const hash = (bytes: Uint8Array | string) => new Bun.CryptoHasher("sha256").update(bytes).digest("hex");

interface InputFile { readonly path: string; readonly sha256: string; readonly bytes: number }
interface InputGroup { readonly name: string; readonly files: readonly InputFile[] }
export interface SourceManifest {
  readonly schema: 1;
  readonly build: GuestBuild;
  readonly source: { readonly head: string; readonly tree: string };
  readonly groups: readonly InputGroup[];
  readonly tools: readonly { readonly name: string; readonly path: string; readonly sha256: string; readonly version: string }[];
  readonly omissions: readonly string[];
}

export interface SourceOptions {
  readonly repository: string;
  readonly build: GuestBuild;
  readonly sysroot: string;
  readonly sdk: string;
  readonly waffle: string;
  readonly boringssl: string;
  readonly rustTargetLib: string;
  readonly tools: Readonly<Record<string, string>>;
  readonly yarrBuild: string | undefined;
}

export function run(command: string[], cwd: string, env: NodeJS.ProcessEnv = process.env): string {
  const result = Bun.spawnSync(command, { cwd, stdin: "ignore", env: { ...env, GIT_OPTIONAL_LOCKS: "0" } });
  if (result.exitCode !== 0) throw new Error(`Guest source check failed: ${result.stderr.toString()}`);
  return result.stdout.toString().trim();
}

export function git(repository: string, ...args: string[]): string {
  return run(["git", "-C", repository].concat(args), repository);
}

function inside(root: string, path: string): boolean {
  const part = relative(root, path);
  return part !== ".." && !part.startsWith("../") && !isAbsolute(part);
}

async function fingerprint(path: string): Promise<{ sha256: string; bytes: number }> {
  const hasher = new Bun.CryptoHasher("sha256");
  let bytes = 0;
  for await (const chunk of Bun.file(path).stream()) {
    hasher.update(chunk);
    bytes += chunk.byteLength;
  }
  return { sha256: hasher.digest("hex"), bytes };
}

async function inputFiles(root: string, path: string, allowedRoots: readonly string[], ancestors: readonly string[] = []): Promise<InputFile[]> {
  const absolute = join(root, path);
  const physical = await realpath(absolute);
  if (!allowedRoots.some(allowed => inside(allowed, physical))) throw new Error(`Source input escapes allowlist: ${path}`);
  if (ancestors.includes(physical)) throw new Error(`Cyclic source input: ${path}`);
  const metadata = await lstat(physical);
  if (metadata.isFile()) {
    return [{ path, ...await fingerprint(physical) }];
  }
  if (!metadata.isDirectory()) throw new Error(`Unsupported source input: ${path}`);
  const names = (await readdir(physical)).filter(name => name !== ".git").toSorted();
  let files: InputFile[] = [];
  for (const name of names) files = files.concat(await inputFiles(root, join(path, name), allowedRoots, ancestors.concat([physical])));
  return files;
}

async function group(name: string, root: string, paths: readonly string[], linkedRoots: readonly string[] = []): Promise<InputGroup> {
  const allowed = await Promise.all([root].concat(linkedRoots).map(path => realpath(path)));
  let files: InputFile[] = [];
  for (const path of paths) files = files.concat(await inputFiles(root, path, allowed));
  return { name, files };
}

type ImportedLinks = "reject" | "within-repository";
async function committedInput(repository: string, path: string, mode: string, links: ImportedLinks): Promise<Uint8Array> {
  const absolute = join(repository, path);
  const metadata = await lstat(absolute);
  if (mode !== "120000") {
    if (!metadata.isFile()) throw new Error(`Repository input must remain a regular file: ${path}`);
    return readFile(absolute);
  }
  if (links === "reject" || !metadata.isSymbolicLink()) throw new Error(`Unsupported symlink in repository inputs: ${path}`);
  if (!inside(await realpath(repository), await realpath(absolute))) throw new Error(`Source link escapes imported repository: ${path}`);
  return readlink(absolute, { encoding: "buffer" });
}

async function committedGroup(name: string, repository: string, paths: readonly string[], links: ImportedLinks = "reject"): Promise<InputGroup> {
  if (git(repository, "status", "--porcelain", "--untracked-files=normal")) throw new Error("Guest repository source must be committed and clean");
  const entries = git(repository, "ls-tree", "-rz", "HEAD", "--", ...paths).split("\0").filter(Boolean);
  const files: InputFile[] = [];
  for (const entry of entries) {
    const match = /^(100644|100755|120000) blob ([0-9a-f]{40})\t(.+)$/.exec(entry);
    if (!match) throw new Error("Guest repository inputs must be regular committed files");
    const [, mode, object, path] = match;
    if (!path || !mode) throw new Error("Missing committed input path or mode");
    const bytes = await committedInput(repository, path, mode, links);
    const blob = new Bun.CryptoHasher("sha1").update(`blob ${bytes.byteLength}\0`).update(bytes).digest("hex");
    if (blob !== object) throw new Error(`Guest repository input differs from committed source: ${path}`);
    files.push({ path, sha256: hash(bytes), bytes: bytes.byteLength });
  }
  return { name, files };
}

function versionArgs(name: string): string[] {
  if (name === "rustc") return ["-vV"];
  if (name === "cargo") return ["-Vv"];
  if (name === "rust-lld") return ["-flavor", "wasm", "--version"];
  return ["--version"];
}

async function tool(name: string, path: string, repository: string) {
  const physical = await realpath(path);
  const flags = versionArgs(name);
  const env = { ...process.env };
  delete env.LLD_REPRODUCE;
  return { name, path: physical, sha256: (await fingerprint(physical)).sha256, version: run([path].concat(flags), repository, env) };
}

async function verifySysrootInputs(options: SourceOptions, groups: readonly InputGroup[]): Promise<void> {
  const receipt: unknown = await Bun.file(join(options.sysroot, "bun-wasm-sysroot.json")).json();
  if (!receipt || typeof receipt !== "object" || !("builderSha256" in receipt) || !("patchSha256" in receipt) || !("libcSha256" in receipt) || !("sdkVersion" in receipt)) throw new Error("Invalid patched sysroot receipt");
  const waffle = groups.find(group => group.name === "waffle-libc");
  const sysroot = groups.find(group => group.name === "sysroot");
  if (waffle?.files.find(file => file.path === "scripts/build-wasi-libc.sh")?.sha256 !== receipt.builderSha256
    || waffle?.files.find(file => file.path === "patches/wasi-libc/preopen-scan.patch")?.sha256 !== receipt.patchSha256
    || sysroot?.files.find(file => file.path === "lib/wasm32-wasip1/libc.a")?.sha256 !== receipt.libcSha256
    || await Bun.file(join(options.sdk, "VERSION")).text() !== receipt.sdkVersion) throw new Error("Patched sysroot receipt does not match installed builder, patch, SDK or libc bytes");
}

export async function captureSourceManifest(options: SourceOptions): Promise<SourceManifest> {
  const { repository, build, sysroot, sdk, waffle, boringssl, rustTargetLib } = options;
  const source = { head: git(repository, "rev-parse", "HEAD"), tree: git(repository, "rev-parse", "HEAD^{tree}") };
  const repositoryPaths = ["Cargo.toml", "Cargo.lock", "rust-toolchain.toml", ".cargo", "env.sh", "package.json", "bun.lock",
    "crates", "third_party", "scripts", "patches", "yarr", "web/src/native-direct-stream.ts", "web/src/dev-html-client.ts"];
  const groups = [await committedGroup("repository", repository, repositoryPaths)];
  const bun = join(repository, "vendor/bun");
  await committedGroup("bun", bun, ["src", "Cargo.toml", "Cargo.lock"], "within-repository");
  groups.push(await group("bun", bun, ["src", "Cargo.toml", "Cargo.lock", "build/debug/codegen", "vendor/lolhtml", "vendor/rust-argon2"]));
  groups.push(await group("boringssl", boringssl, ["CMakeLists.txt", "cmake", "include", "crypto", "ssl", "gen", "third_party", "util", "decrepit/cfb/cfb.cc", "decrepit/blowfish/blowfish.cc", "decrepit/macros.h"]));
  groups.push(await group("waffle-libc", waffle, ["package.json", "scripts/build-wasi-libc.sh", "patches/wasi-libc/preopen-scan.patch"]));
  groups.push(await group("sysroot", sysroot, ["bun-wasm-sysroot.json", "include", "lib"], [sdk]));
  groups.push(await group("sdk", sdk, ["VERSION", "lib/clang"]));
  groups.push(await group("rust-target", rustTargetLib, ["."]));
  await verifySysrootInputs(options, groups);
  if (build === "tools") {
    if (!options.yarrBuild) throw new Error("Tools require YARR_BUILD_DIR");
    const paths = ["build/yarr/.bunwasm-inputs", "build/yarr/compile_commands.json", "inputs/wasi.cmake",
      "build/yarr/lib/libWTF.a", "build/yarr/lib/libbmalloc.a", "icu/prefix/lib/libicuuc.a", "icu/prefix/lib/libicui18n.a",
      "icu/prefix/lib/libicudata.a", "webkit/Source/JavaScriptCore/yarr", "webkit/Source/JavaScriptCore/runtime/OptionsList.h",
      "build/yarr/JavaScriptCore/DerivedSources/yarr/YarrCanonicalizeUnicode.cpp",
      "build/yarr/JavaScriptCore/DerivedSources/yarr/RegExpJitTables.h", "build/yarr/JavaScriptCore/DerivedSources/yarr/UnicodePatternTables.h", "build/yarr/JavaScriptCore/PrivateHeaders/JavaScriptCore/JSCWebPreferenceOptions.h"];
    groups.push(await group("yarr-prebuild", options.yarrBuild, paths));
  }
  const tools = await Promise.all(Object.entries(options.tools).map(([name, path]) => tool(name, path, repository)));
  if (git(repository, "rev-parse", "HEAD") !== source.head || git(repository, "status", "--porcelain", "--untracked-files=normal")) throw new Error("Guest source changed while collecting manifest");
  return {
    schema: 1, build, source, groups, tools,
    omissions: [
      "Allowlisted start/end snapshots detect persistent drift, not changes restored between snapshots, an observed compiler dependency graph or proof of execution.",
      "Cargo registry/git cache source bytes are not inventoried; Cargo.lock records resolutions and registry checksums.",
      "Ambient environment, user/global Cargo configuration, host shared libraries and intermediate build-cache provenance are not inventoried.",
      "Waffle browser runtime is not compiled into this guest; only its checksum-verified released-source libc builder and patch are inventoried.",
      "Tools record the support archives, compiler flags, input stamp and direct Yarr sources. Other WebKit and ICU headers are outside the snapshot.",
    ],
  };
}

function rustCacheTool(repository: string): string {
  const wrapper = process.env.RUSTC_WRAPPER;
  if (!wrapper) return "";
  const sccache = Bun.which("sccache");
  if (!sccache || ![realpathSync(sccache), realpathSync(join(repository, "scripts/rustc-cache.sh"))].includes(realpathSync(wrapper))
    || run([sccache, "--version"], repository) !== "sccache 0.19.0") throw new Error("Only sccache 0.19.0 through scripts/rustc-cache.sh is supported as RUSTC_WRAPPER for qualified guest receipts");
  return realpathSync(sccache);
}

function rustTools(repository: string) {
  if (process.env.RUSTC_WORKSPACE_WRAPPER) throw new Error("RUSTC_WORKSPACE_WRAPPER is not supported for qualified guest receipts");
  rustCacheTool(repository);
  for (const name of ["RUSTFLAGS", "CARGO_ENCODED_RUSTFLAGS", "CARGO_TARGET_WASM32_WASIP1_RUSTFLAGS"]) {
    if (/linker\s*=/.test(process.env[name] ?? "")) throw new Error(`${name} linker override is not supported for qualified guest receipts`);
  }
  const rustc = realpathSync(run(["rustup", "which", "rustc"], repository));
  if (process.env.RUSTC && realpathSync(process.env.RUSTC) !== rustc) throw new Error("RUSTC must be the active Rustup compiler executable, not a dispatcher or override");
  const sysroot = run([rustc, "--print", "sysroot"], repository);
  const host = /^host: (.+)$/m.exec(run([rustc, "-vV"], repository))?.[1];
  if (!host || !/^[a-zA-Z0-9_-]+$/.test(host)) throw new Error("Missing Rust compiler host identity");
  const linker = realpathSync(join(sysroot, "lib/rustlib", host, "bin/rust-lld"));
  const selected = process.env.CARGO_TARGET_WASM32_WASIP1_LINKER;
  if (selected && realpathSync(selected) !== linker) throw new Error("CARGO_TARGET_WASM32_WASIP1_LINKER must be the active compiler's rust-lld");
  const cargo = realpathSync(run(["rustup", "which", "cargo"], repository));
  if (process.env.GUEST_CARGO && realpathSync(process.env.GUEST_CARGO) !== cargo) throw new Error("GUEST_CARGO must be the active Rustup Cargo executable");
  return { rustc, cargo, "rust-lld": linker };
}

function nodeExecutable(repository: string): string {
  const path = run(["node", "-p", "process.execPath"], repository);
  if (!isAbsolute(path)) throw new Error("Node must report its actual executable path");
  return realpathSync(path);
}

export function guestToolEnvironment(repository: string): string {
  const tools = rustTools(repository);
  const node = nodeExecutable(repository);
  const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
  return [
    `export RUSTC=${quote(tools.rustc)}`,
    `export GUEST_CARGO=${quote(tools.cargo)}`,
    `export CARGO_TARGET_WASM32_WASIP1_LINKER=${quote(tools["rust-lld"])}`,
    `export RUSTC_WRAPPER=${quote(rustCacheTool(repository) ? join(repository, "scripts/rustc-cache.sh") : "")} RUSTC_WORKSPACE_WRAPPER=''`,
    `export PATH=${quote(dirname(node))}:"$PATH"`,
  ].join("\n");
}

export function sourceOptions(repository: string, sysroot: string, build: GuestBuild): SourceOptions {
  if (process.env.BUNWASM_JS_OVERRIDE_DIR !== undefined) throw new Error("BUNWASM_JS_OVERRIDE_DIR is not supported for qualified guest receipts");
  const sdk = process.env.WASI_SDK_PATH;
  if (!sdk) throw new Error("Source env.sh before recording guest inputs");
  if (process.env.BUN_CODEGEN_DIR && resolve(process.env.BUN_CODEGEN_DIR) !== join(repository, "vendor/bun/build/debug/codegen")) throw new Error("Guest manifest requires the default Bun codegen directory");
  if (process.env.WASI_SDK && realpathSync(process.env.WASI_SDK) !== realpathSync(sdk)) throw new Error("WASI_SDK must match WASI_SDK_PATH for a guest manifest");
  const rust = rustTools(repository);
  const tools: Record<string, string> = { ...rust, node: nodeExecutable(repository), bun: process.execPath };
  const cache = rustCacheTool(repository);
  if (cache) tools.sccache = cache;
  for (const name of ["clang", "clang++", "llvm-ar", "wasm-ld"]) tools[name] = join(sdk, "bin", name);
  for (const name of ["cmake", "ninja", "wasm-opt"]) {
    const path = Bun.which(name);
    if (!path) throw new Error(`Missing guest tool: ${name}`);
    tools[name] = path;
  }
  return {
    repository, sysroot, build, sdk, tools,
    waffle: waffleNativeDirectory(),
    boringssl: process.env.BUNWASM_BORINGSSL_SOURCE ?? join(repository, "vendor/boringssl"),
    rustTargetLib: run([rust.rustc, "--print", "target-libdir", "--target", "wasm32-wasip1"], repository),
    yarrBuild: process.env.YARR_BUILD_DIR ?? "/work/tmp/bun-wasm-yarr",
  };
}

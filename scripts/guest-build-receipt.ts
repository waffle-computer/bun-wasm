import { wasmMemoryLimits } from "./wasm-memory.ts";
import { basename, join, resolve } from "node:path";
import { captureSourceManifest, git, guestBuilds, guestToolEnvironment, hash, run, sourceOptions, type GuestBuild, type SourceManifest, type SourceOptions } from "./guest-source-manifest.ts";
import { LOCAL_LIBRARY, SYSROOT_RECEIPT, type SysrootReceipt } from "./wasi-library.ts";

const root = resolve(import.meta.dir, "..");

export interface GuestBuildInputs {
  readonly bunHead: string;
  readonly bunTree: string;
  /** The commit of the C library that the program links, or `local`. */
  readonly library: string;
  readonly sysrootReceiptSha256: string;
  readonly sourceManifest: SourceManifest;
  readonly sourceManifestSha256: string;
}

export interface ArtifactIdentity {
  readonly artifactSha256: string;
  readonly artifactBytes: number;
}
export interface GuestBuildReceipt extends GuestBuildInputs {
  readonly artifact: ArtifactIdentity;
}

export function artifactIdentity(bytes: Uint8Array): ArtifactIdentity {
  return { artifactSha256: hash(bytes), artifactBytes: bytes.byteLength };
}
function parseArtifactIdentity(value: unknown): ArtifactIdentity {
  if (!record(value) || !digest(value.artifactSha256, 64) || typeof value.artifactSha256 !== "string"
    || typeof value.artifactBytes !== "number" || !Number.isSafeInteger(value.artifactBytes) || value.artifactBytes < 8) throw new Error("Invalid program artifact identity");
  return { artifactSha256: value.artifactSha256, artifactBytes: value.artifactBytes };
}

async function readInputs(options: SourceOptions): Promise<GuestBuildInputs> {
  const { repository, sysroot } = options;
  const vendor = join(repository, "vendor/bun");
  if (git(vendor, "status", "--porcelain", "--untracked-files=normal")) throw new Error("Guest source changed during the build: vendor/bun has local changes");
  const sourceManifest = await captureSourceManifest(options);
  const sysrootReceipt = await Bun.file(join(sysroot, SYSROOT_RECEIPT)).bytes();
  const { libc } = JSON.parse(new TextDecoder().decode(sysrootReceipt)) as SysrootReceipt;
  return {
    bunHead: git(vendor, "rev-parse", "HEAD"),
    bunTree: git(vendor, "rev-parse", "HEAD^{tree}"),
    library: libc,
    sysrootReceiptSha256: hash(sysrootReceipt),
    sourceManifest, sourceManifestSha256: hash(JSON.stringify(sourceManifest)),
  };
}

export async function prepareGuestBuildInputs(options: SourceOptions): Promise<GuestBuildInputs> {
  run(["bash", join(options.repository, "scripts/sync-bun.sh"), "--check"], options.repository);
  return readInputs(options);
}

export async function writeGuestBuildReceipt(options: SourceOptions, artifact: string, inputs: GuestBuildInputs): Promise<GuestBuildReceipt> {
  const current = await readInputs(options);
  const unchanged = current.bunHead === inputs.bunHead && current.bunTree === inputs.bunTree
    && current.sysrootReceiptSha256 === inputs.sysrootReceiptSha256 && current.sourceManifestSha256 === inputs.sourceManifestSha256;
  if (!unchanged) throw new Error("Guest source or toolchain changed during the build");
  if (basename(artifact) !== guestBuilds[inputs.sourceManifest.build].artifact) throw new Error("Guest artifact name does not match selected build");
  const bytes = await Bun.file(artifact).bytes();
  const receipt = { ...inputs, artifact: artifactIdentity(bytes) };
  verifyGuestBuildReceipt(bytes, receipt);
  await Bun.write(`${artifact}.build.json`, JSON.stringify(receipt, null, 2) + "\n");
  return receipt;
}

export function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function digest(value: unknown, length: number): boolean {
  return typeof value === "string" && new RegExp(`^[0-9a-f]{${length}}$`).test(value);
}

function validFiles(value: unknown): boolean {
  if (!Array.isArray(value) || !value.length) return false;
  return value.every(file => record(file) && typeof file.path === "string" && file.path.length > 0
    && !file.path.startsWith("/") && !file.path.split("/").includes("..")
    && digest(file.sha256, 64) && Number.isSafeInteger(file.bytes) && Number(file.bytes) >= 0)
    && new Set(value.map(file => file.path)).size === value.length;
}

function verifyManifest(value: unknown): asserts value is SourceManifest {
  if (!record(value) || value.schema !== 1 || !isGuestBuild(value.build)) throw new Error("Invalid guest source manifest schema/build");
  if (!record(value.source) || !digest(value.source.head, 40) || !digest(value.source.tree, 40)) throw new Error("Invalid guest source manifest commit/tree");
  if (!Array.isArray(value.groups) || !value.groups.every(group => record(group) && typeof group.name === "string" && validFiles(group.files))) throw new Error("Invalid guest source manifest files");
  const required = ["repository", "bun", "waffle-libc", "sysroot", "sdk", "rust-target", "boringssl"];
  if (value.build === "tools") required.push("yarr-prebuild");
  const names = value.groups.map(group => group.name);
  if (names.length !== required.length || new Set(names).size !== names.length || required.some(name => !names.includes(name))) throw new Error("Missing guest source manifest group");
  if (!Array.isArray(value.tools) || !value.tools.every(tool => record(tool) && typeof tool.name === "string" && typeof tool.path === "string" && tool.path.length > 0 && digest(tool.sha256, 64) && typeof tool.version === "string" && tool.version.length > 0)) throw new Error("Invalid guest source manifest tools");
  const tools = value.tools.map(tool => tool.name);
  if (new Set(tools).size !== tools.length || ["rustc", "cargo", "bun", "node", "rust-lld", "clang", "clang++", "llvm-ar", "wasm-ld", "cmake", "ninja"].some(name => !tools.includes(name))) throw new Error("Missing guest source manifest tool");
  if (!tools.includes("wasm-opt")) throw new Error("Missing guest optimizer identity");
  if (!Array.isArray(value.omissions) || !value.omissions.length || !value.omissions.every(item => typeof item === "string" && item.length > 0)) throw new Error("Missing guest source manifest omissions");
}

function isGuestBuild(value: unknown): value is GuestBuild {
  return typeof value === "string" && Object.hasOwn(guestBuilds, value);
}

export function verifyGuestBuildReceipt(bytes: Uint8Array, value: unknown): asserts value is GuestBuildReceipt {
  if (!record(value)) throw new Error("Invalid guest build receipt");
  for (const [field, length] of [["bunHead", 40], ["bunTree", 40], ["sysrootReceiptSha256", 64], ["sourceManifestSha256", 64]] as const) {
    if (!digest(value[field], length)) throw new Error(`Invalid guest build receipt: ${field}`);
  }
  if (value.library !== LOCAL_LIBRARY && !digest(value.library, 40)) throw new Error("Invalid guest build receipt: library");
  verifyManifest(value.sourceManifest);
  if (hash(JSON.stringify(value.sourceManifest)) !== value.sourceManifestSha256) throw new Error("Guest source manifest digest mismatch");
  const sysroot = value.sourceManifest.groups.find(group => group.name === "sysroot");
  if (sysroot?.files.find(file => file.path === SYSROOT_RECEIPT)?.sha256 !== value.sysrootReceiptSha256) throw new Error("Guest sysroot receipt differs from source manifest");
  const artifact = parseArtifactIdentity(value.artifact);
  if (artifact.artifactBytes !== bytes.byteLength || artifact.artifactSha256 !== hash(bytes)) throw new Error("Guest build receipt does not match artifact bytes");
  const module = new WebAssembly.Module(Uint8Array.from(bytes));
  if (WebAssembly.Module.customSections(module, "dylink.0").length || wasmMemoryLimits(bytes).some(memory => memory.shared)) {
    throw new Error("Expected a standalone program with private memory");
  }
}

if (import.meta.main) {
  const sysroot = process.env.BUN_WASM_SYSROOT;
  if (!sysroot) throw new Error("Source env.sh before building a guest");
  const [command, argument, snapshot, ...extra] = process.argv.slice(2);
  if (extra.length) throw new Error("Unexpected guest receipt arguments");
  if (command === "environment") {
    console.log(guestToolEnvironment(root));
  } else if (command === "inputs" && isGuestBuild(argument) && !snapshot) {
    console.log(JSON.stringify(await prepareGuestBuildInputs(sourceOptions(root, sysroot, argument))));
  } else if (command === "write" && argument && snapshot) {
    const inputs: unknown = await Bun.file(snapshot).json();
    const bytes = await Bun.file(argument).bytes();
    if (!record(inputs)) throw new Error("Invalid guest build inputs");
    verifyManifest(inputs.sourceManifest);
    const options = sourceOptions(root, sysroot, inputs.sourceManifest.build);
    const receipt = { ...inputs, artifact: artifactIdentity(bytes) };
    verifyGuestBuildReceipt(bytes, receipt);
    await writeGuestBuildReceipt(options, argument, receipt);
  } else {
    throw new Error("Usage: guest-build-receipt.ts environment | inputs BUILD | write ARTIFACT INPUTS_FILE");
  }
}

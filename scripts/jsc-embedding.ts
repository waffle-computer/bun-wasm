import { programKind, verifyProgramSide, type ProgramFiles } from "./engine-kind.ts";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { artifactIdentity, verifyGuestBuildReceipt, verifyGuestCompanions } from "./guest-build-receipt";

const root = resolve(import.meta.dir, "..");
const hash = (bytes: Uint8Array) => new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
export const jscEmbeddingArchives = ["build/jsc/lib/libJavaScriptCore.a", "build/jsc/lib/libWTF.a", "build/jsc/lib/libbmalloc.a", "icu/prefix/lib/libicuuc.a", "icu/prefix/lib/libicui18n.a", "icu/prefix/lib/libicudata.a", "shim/libwasi-compat.a"];

function git(...args: string[]): string {
  return execFileSync("git", ["-C", root].concat(args), { encoding: "utf8" }).trim();
}

function inputs() {
  if (git("status", "--porcelain", "--untracked-files=normal")) throw new Error("JSC embedding source must be committed and clean");
  const build = process.env.JSC_BUILD_DIR;
  if (!build) throw new Error("Set JSC_BUILD_DIR to the validated prebuild");
  execFileSync("bash", ["-c", 'source "$1/jsc/common.sh"; check_jsc_inputs_stamp', "jsc-inputs", root], { stdio: ["ignore", "ignore", "inherit"] });
  return {
    sourceHead: git("rev-parse", "HEAD"),
    sourceTree: git("rev-parse", "HEAD^{tree}"),
    jscInputsSha256: readFileSync(join(build, "build/jsc/.bunwasm-inputs"), "utf8").trim(),
    archives: jscEmbeddingArchives
      .map(path => ({ path, sha256: hash(readFileSync(join(build, path))) })),
  };
}

function embeddingProgram(bytes: ProgramFiles<Uint8Array>) {
  if (bytes.kind !== "jsc" || programKind(new WebAssembly.Module(Uint8Array.from(bytes.core))) !== "jsc") throw new Error("JSC embedding requires the declared JSC pair");
  verifyProgramSide("jsc", new WebAssembly.Module(Uint8Array.from(bytes.side)));
  return { kind: "jsc", core: artifactIdentity(bytes.core), side: artifactIdentity(bytes.side) };
}

export function verifyEmbeddingReceipt(value: unknown, expected: ReturnType<typeof inputs>, bytes: ProgramFiles<Uint8Array>): void {
  const receipt = { ...expected, program: embeddingProgram(bytes) };
  if (JSON.stringify(value) !== JSON.stringify(receipt)) throw new Error("JSC embedding source/prebuild/artifact receipt mismatch");
}

export async function verifyJscEmbedding(artifactName: string, current = inputs()): Promise<void> {
  const artifact = resolve(artifactName);
  const bytes = await Bun.file(artifact).bytes();
  const side = await Bun.file(join(dirname(artifact), "jsc-engine.wasm")).bytes();
  verifyEmbeddingReceipt(await Bun.file(`${artifact}.embedding.json`).json(), current, { kind: "jsc", core: bytes, side });
  const receipt: unknown = await Bun.file(`${artifact}.build.json`).json();
  verifyGuestBuildReceipt(bytes, receipt);
  await verifyGuestCompanions(receipt, dirname(artifact));
  console.log(`JSC source ${current.sourceHead}; guest sha256 ${hash(bytes)}`);
}

if (import.meta.main) {
  const [command, artifactName, snapshot] = process.argv.slice(2);
  const current = inputs();
  if (command === "inputs") {
    console.log(JSON.stringify(current));
  } else if (command === "write" && artifactName && snapshot) {
    if (JSON.stringify(current) !== snapshot) throw new Error("JSC embedding inputs changed during build");
    const core = await Bun.file(artifactName).bytes();
    const side = await Bun.file(join(dirname(artifactName), "jsc-engine.wasm")).bytes();
    await Bun.write(`${artifactName}.embedding.json`, JSON.stringify({ ...current, program: embeddingProgram({ kind: "jsc", core, side }) }));
  } else if (command === "verify" && artifactName) {
    await verifyJscEmbedding(artifactName, current);
  } else {
    throw new Error("Usage: jsc-embedding.ts inputs | write ARTIFACT INPUTS_JSON | verify ARTIFACT");
  }
}

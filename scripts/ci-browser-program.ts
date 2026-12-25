import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import { artifactIdentity, verifyGuestBuildReceipt, verifyGuestCompanions } from "./guest-build-receipt.ts";
import { git, guestBuilds } from "./guest-source-manifest.ts";
import type { ProgramInputSnapshot } from "./guest-core-receipt.ts";
import { isPreparedReceipt } from "../src/program-files.ts";
import { preparedPath, readPrepared } from "./prepared-receipt.ts";
import { writeProgramDelivery } from "./ci-program-delivery.ts";
import { assertShippedGuestHasNoNames } from "./wasm-name-sections.ts";

type Source = ProgramInputSnapshot["source"];
const BUILDS = ["browser", "tools", "pm"] as const;

export type BrowserProgram = Awaited<ReturnType<typeof verifyBrowserProgram>>;

export async function verifyBrowserProgram(directory: string, source: Source) {
  const files: { name: string; bytes: Uint8Array }[] = [];
  const programs = [];
  for (const build of BUILDS) {
    const name = guestBuilds[build].artifact;
    const bytes = await Bun.file(join(directory, name)).bytes();
    assertShippedGuestHasNoNames(name, bytes);
    const receiptBytes = await Bun.file(join(directory, `${name}.build.json`)).bytes();
    const receipt: unknown = JSON.parse(new TextDecoder().decode(receiptBytes));
    verifyGuestBuildReceipt(bytes, receipt);
    assert.equal(receipt.sourceManifest.build, build, `Standard ${build} recipe required`);
    assert.deepEqual(receipt.sourceManifest.source, source, `${build} source mismatch`);
    assert.equal(receipt.profile, undefined, `${build} split profile required`);
    await verifyGuestCompanions(receipt, directory);
    programs.push({ build, name, ...artifactIdentity(bytes), source: receipt.sourceManifest.source,
      inputs: { bunHead: receipt.bunHead, bunTree: receipt.bunTree, sysrootReceiptSha256: receipt.sysrootReceiptSha256 } });
    files.push({ name, bytes }, { name: `${name}.build.json`, bytes: receiptBytes });
    const prepared = await readPrepared(join(directory, name));
    assert(isPreparedReceipt(prepared) && prepared.output.sha256 === artifactIdentity(bytes).artifactSha256, `${name} was prepared as another file`);
    files.push({ name: preparedPath(name), bytes: new TextEncoder().encode(`${JSON.stringify(prepared)}\n`) });
  }
  for (const program of programs.slice(1)) assert.deepEqual(programs[0]?.inputs, program.inputs, "The programs were built from different sources of Bun or another sysroot");
  return { files, delivery: { schema: 1, profile: "split", source, programs, files: files.map(file => ({ name: file.name, ...artifactIdentity(file.bytes) })) } };
}

export async function exportBrowserProgram(directory: string, output: string, source: Source): Promise<void> {
  const verified = await verifyBrowserProgram(directory, source);
  await writeProgramDelivery(output, verified.files, verified.delivery);
}

/** What `exportBrowserProgram` wrote, after a way that could have changed it. */
export async function verifyDelivery(directory: string, source: Source): Promise<BrowserProgram> {
  const program = await verifyBrowserProgram(directory, source);
  assert.deepEqual(await Bun.file(join(directory, "delivery.json")).json(), program.delivery, "Browser delivery metadata mismatch");
  assert.equal(await Bun.file(join(directory, "source.txt")).text(), `${source.head}\n${source.tree}\n`, "Browser source label mismatch");
  return program;
}

if (import.meta.main) {
  const [command, directory, ...extra] = process.argv.slice(2);
  assert(directory && extra.length === 0 && (command === "export" || command === "verify"), "Usage: ci-browser-program.ts export OUTPUT | verify INPUT");
  const root = resolve(import.meta.dir, "..");
  const source = { head: git(root, "rev-parse", "HEAD"), tree: git(root, "rev-parse", "HEAD^{tree}") };
  if (command === "export") await exportBrowserProgram(join(root, "dist"), resolve(directory), source);
  else await verifyDelivery(resolve(directory), source);
}

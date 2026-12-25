/**
 * Prepares programs for the kernel, so that no page has to do it at their first start:
 *
 *   bun scripts/prepare-guest.ts dist/bun-browser.wasm
 *
 * The file is replaced. `dist/bun-browser.prepared.json` beside it is what `installBun` takes as `prepared`.
 */
import { loadWafflifyPreparation } from "@waffle-os/runtime/tooling";

const WASM = /\.wasm$/;
const paths = process.argv.slice(2);
if (paths.length === 0 || !paths.every(path => WASM.test(path))) throw new Error("Usage: prepare-guest.ts FILE.wasm…");

const preparation = await loadWafflifyPreparation();
for (const path of paths) {
  const before = await Bun.file(path).bytes();
  const { bytes, operation } = preparation.prepare(before);
  await Bun.write(path, bytes);
  await Bun.write(path.replace(WASM, ".prepared.json"), `${JSON.stringify(operation.receipt)}\n`);
  console.log(`${path}: ${before.byteLength} bytes, prepared ${bytes.byteLength}`);
}

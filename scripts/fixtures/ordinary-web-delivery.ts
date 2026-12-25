import { join } from "node:path";
import { fixtureReceipt, wasm } from "../../tests/package/guest-receipt-fixture.ts";
import { preparedFixture } from "../../tests/package/prepared-fixture.ts";
import { preparedPath } from "../prepared-receipt.ts";
import { guestBuilds, hash } from "../guest-source-manifest.ts";

export const deliveryFixtureSource = fixtureReceipt(wasm, "browser").sourceManifest.source;

export async function writeBrowserDeliveryFixture(directory: string, source = deliveryFixtureSource): Promise<void> {
  for (const build of ["browser", "tools", "pm"] as const) {
    const receipt = fixtureReceipt(wasm, build);
    const sourceManifest = { ...receipt.sourceManifest, source };
    const program = join(directory, guestBuilds[build].artifact);
    await Bun.write(program, wasm);
    await Bun.write(`${program}.build.json`, JSON.stringify({ ...receipt, sourceManifest, sourceManifestSha256: hash(JSON.stringify(sourceManifest)) }) + "\n");
    await Bun.write(preparedPath(program), JSON.stringify(preparedFixture(wasm)) + "\n");
  }
}

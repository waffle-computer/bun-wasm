// The writer says more only after the program has let the input go, and the program goes on only when that is there. See run.sh.
import { existsSync, writeFileSync } from "node:fs";

const LOOK_MS = 20;
/** Long enough for a reader that still listens to take what has come. */
const SETTLE_MS = 100;
export async function letGo(name: string): Promise<void> {
  await Bun.sleep(SETTLE_MS);
  writeFileSync(`released-${name}`, "");
  while (!existsSync(`sent-${name}`)) await Bun.sleep(LOOK_MS);
  await Bun.sleep(SETTLE_MS);
}

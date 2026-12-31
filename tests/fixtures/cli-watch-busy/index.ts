// A program that computes doesn't hear of a change before it is done, and Ctrl+C ends it at once by the
// signal. Bun restarts it and answers status 0, so here `expected.txt` says what this runtime prints.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { type Lab, runCases } from "./lab.ts";

/** Only the end of a hang. */
const LONG_MS = 60_000;
const computes = (ms: number) => `await Bun.sleep(1); require("node:fs").writeFileSync("busy", ""); const end = Date.now() + ${ms}; while (Date.now() < end); console.log("done")`;
async function isBusy(lab: Lab) {
  while (!existsSync(join(lab.folder, "busy"))) await Bun.sleep(5);
}

await runCases({
  async "a change while it computes"(lab) {
    lab.put("a.ts", computes(500));
    lab.start(["--watch", "a.ts"]);
    await isBusy(lab);
    lab.put("a.ts", `console.log("next")`);
    await lab.hears("done\nnext\n");
  },
  async "Ctrl+C while it computes"(lab) {
    lab.put("a.ts", computes(LONG_MS));
    lab.start(["--watch", "a.ts"]);
    await isBusy(lab);
    lab.signal("SIGINT");
    await lab.ends();
  },
});

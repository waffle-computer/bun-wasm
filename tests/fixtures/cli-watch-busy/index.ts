// Where this runtime differs from Bun, so here `expected.txt` says what this one prints. A program that
// computes doesn't hear of a change before it is done, and Ctrl+C ends it at once by the signal: Bun restarts
// it and answers status 0. After `process.chdir()` Bun looks for the entry in the new folder.
import { runCases } from "./lab.ts";

/** Only the end of a hang. */
const LONG_MS = 60_000;
const computes = (ms: number) => `await Bun.sleep(1); require("node:fs").writeFileSync("busy", ""); const end = Date.now() + ${ms}; while (Date.now() < end); console.log("done")`;

await runCases({
  async "a change while it computes"(lab) {
    lab.put("a.ts", computes(500));
    lab.start(["--watch", "a.ts"]);
    await lab.appears("busy");
    lab.put("a.ts", `console.log("next")`);
    await lab.hears("done\nnext\n");
  },
  async "an entry from the folder where the program began"(lab) {
    lab.put("other/a.txt", "");
    lab.put("a.ts", `process.chdir("other"); console.log("one")`);
    lab.start(["--watch", "a.ts"]);
    await lab.hears("one\n");
    lab.put("a.ts", `console.log("next")`);
    await lab.hears("next\n");
  },
  async "Ctrl+C while it computes"(lab) {
    lab.put("a.ts", computes(LONG_MS));
    lab.start(["--watch", "a.ts"]);
    await lab.appears("busy");
    lab.signal("SIGINT");
    await lab.ends();
  },
});

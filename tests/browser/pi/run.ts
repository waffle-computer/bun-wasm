/** Uses Pi, a coding agent from npm, in the terminal of the built playground: `bun tests/browser/pi/run.ts` (options in ../visitors.ts). */
import assert from "node:assert/strict";
import { deskOf } from "../desk.ts";
import { Visit } from "../playground/visit.ts";
import { runCases } from "../visitors.ts";
import { usePi } from "./session.ts";

/** Downloading and writing Pi's 16,000 files is most of it. */
const CASE_MS = 900_000;
/** Longer than Pi takes for a step, so that only a hang meets it. */
const STEP_MS = 120_000;

async function session(visit: Visit): Promise<void> {
  // Nothing has to stay after it, and the packages would fill the profile.
  const tab = await visit.open("mode=memory");
  const start = performance.now();
  await usePi(deskOf(tab, STEP_MS), step => console.log(`  ${step} (${Math.round(performance.now() - start)} ms)`));
  assert.deepEqual(tab.problems, []);
}

await runCases({
  site: "web/dist",
  visit: (context, url) => new Visit(context, url),
  cases: { "installs Pi, lets it run a command and edit a file, and leaves it": session },
  caseMs: CASE_MS,
});

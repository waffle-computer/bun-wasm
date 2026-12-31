/**
 * Uses programs from npm in the terminal of the built playground, and compares each step with Bun on Linux:
 * `RECORDS=FOLDER bun tests/browser/programs/run.ts` (options in ../visitors.ts). `native.ts` has written FOLDER/native before.
 */
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { deskOf } from "../desk.ts";
import { linkOf, openLink } from "../playground/preview-cases.ts";
import { Visit } from "../playground/visit.ts";
import { runCases } from "../visitors.ts";
import { Session, type Step } from "./session.ts";
import { type Program, sessions } from "./sessions.ts";

const CASE_MS = 900_000;
/** Longer than a program takes for a step, so that only a hang meets it. */
const STEP_MS = 120_000;
const { RECORDS } = process.env;
if (!RECORDS) throw new Error("RECORDS names the folder of the records");

const at = process.argv.indexOf("--browser");
const browser = at < 0 ? "chromium" : process.argv[at + 1]!;
await mkdir(join(RECORDS, browser), { recursive: true });

function differenceOf(here: Step, there: Step | undefined): string | undefined {
  if (!there) return here.status === 0 ? undefined : `${here.name}: ${here.status}\n${here.said}`;
  const isSame = here.isCompared === false || there.isCompared === false || here.said === there.said;
  if (here.status === there.status && isSame) return undefined;
  return `${here.name}: ${here.status}, on Linux ${there.status}\n<<< here\n${here.said}\n>>> on Linux\n${there.said}`;
}

const caseOf = (id: string, { use, hasProject = true }: Program) => async (visit: Visit): Promise<void> => {
  const native = await Bun.file(join(RECORDS, "native", `${id}.json`)).json() as readonly Step[];
  const tab = await visit.open("mode=memory");
  const session: Session = new Session(deskOf(tab, STEP_MS), id, ({ name, status, ms }) => {
    console.log(`${id}: ${name} → ${status} (${ms} ms)`);
    void Bun.write(join(RECORDS, browser, `${id}.json`), JSON.stringify(session.steps, undefined, 1));
  }, async port => openLink(visit, await linkOf(tab, port)));
  if (hasProject) await session.install();
  await use(session);
  const there = new Map(native.map(step => [step.name, step]));
  const differences = session.steps.flatMap(step => differenceOf(step, there.get(step.name)) ?? []).concat(tab.problems);
  if (differences.length > 0) throw new Error(differences.join("\n\n"));
};

await runCases({
  site: "web/dist",
  visit: (context, url) => new Visit(context, url),
  cases: Object.fromEntries(Object.entries(sessions).map(([id, program]) => [id, caseOf(id, program)])),
  caseMs: CASE_MS,
});

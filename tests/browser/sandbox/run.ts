/** Uses the built sandbox as a visitor does: `bun tests/browser/sandbox/run.ts [NAME…]` (options in ../visitors.ts). */
import { runCases } from "../visitors.ts";
import { cases } from "./cases.ts";
import { notRunYet } from "./projects.ts";
import { Visit } from "./visit.ts";

await runCases({ site: "sandbox/dist", visit: (context, url) => new Visit(context, url), cases, caseMs: 600_000, after: notRunYet(new Set(Object.keys(cases))) });

/** Uses the built sandbox as a visitor does: `bun tests/browser/sandbox/run.ts [NAME…]` (options in ../visitors.ts). */
import { runCases } from "../visitors.ts";
import { cases, skips } from "./cases.ts";
import { Visit } from "./visit.ts";

await runCases({ site: "sandbox/dist", visit: (context, url) => new Visit(context, url), cases, skips, caseMs: 600_000 });

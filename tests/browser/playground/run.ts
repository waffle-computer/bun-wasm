/** Uses the built playground as a visitor does: `bun tests/browser/playground/run.ts [NAME…]` (options in ../visitors.ts). */
import { runCases } from "../visitors.ts";
import { cases } from "./cases.ts";
import { previewCases } from "./preview-cases.ts";
import { terminalCases } from "./terminal-cases.ts";
import { Visit } from "./visit.ts";

await runCases({ site: "web/dist", visit: (context, url) => new Visit(context, url), cases: { ...cases, ...previewCases, ...terminalCases }, caseMs: 180_000 });

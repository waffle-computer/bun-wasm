/**
 * Uses the sandbox in Safari on an iPhone simulator: a template installs its packages, its page comes, and a tap counts.
 *
 *   bun tests/browser/sandbox/iphone.ts --agent COMMAND [--url https://bun.waffleos.dev/] [TEMPLATE…]
 *
 * COMMAND is an `agent-device` that is bound to the simulator. Nothing is put into the page: all that this sees is what
 * Safari tells assistive technology, and the tap is a finger's.
 */
import { parseArgs } from "node:util";
import { withQuery } from "../visitors.ts";

const SAFARI = "com.apple.mobilesafari";
/** Longer than an install and a first page take on a phone, so that only a hang meets it. */
const WAIT_MS = 900_000;
const COMMAND_MS = 60_000;
const POLL_MS = 1500;
const SHOWN = 40;

const { values: { agent, url }, positionals } = parseArgs({
  allowPositionals: true,
  options: { agent: { type: "string" }, url: { type: "string", default: "https://bun.waffleos.dev/" } },
});
if (agent === undefined) throw new Error("--agent is the command that drives the simulator");
const chosen = positionals.length > 0 ? positionals : ["vite-react", "hono"];

interface Node { readonly index: number; readonly parentIndex?: number; readonly kind?: string; readonly label?: string; readonly value?: string; readonly ref?: string; readonly enabled?: boolean }
interface Answer { readonly success: boolean; readonly data?: { readonly nodes?: readonly Node[] } }

async function tell(...args: readonly string[]): Promise<Answer> {
  const child = Bun.spawn([agent!].concat(args, "--json"), { stdout: "pipe", stderr: "pipe", timeout: COMMAND_MS });
  const [out, error] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  const answer = child.exitCode === 0 ? JSON.parse(out) as Answer : undefined;
  if (!answer?.success) throw new Error(`${args[0]} failed: ${(out + error).slice(-1000)}`);
  return answer;
}

const textOf = ({ label = "", value = "" }: Node): string => `${label} ${value}`.trim();
/** All nodes below the frame that shows the project's page. A parent is always before its children. */
function inPreview(nodes: readonly Node[]): readonly Node[] {
  const inside = new Set(nodes.filter(({ label }) => label === "App preview").map(({ index }) => index));
  return nodes.filter(({ index, parentIndex }) => parentIndex !== undefined && inside.has(parentIndex) && inside.add(index));
}

let seen: readonly Node[] = [];
/** The button of the project's page, once the page shows `count`. */
async function buttonAt(count: number): Promise<Node> {
  const shown = new RegExp(`\\b${count}\\b`);
  const late = Date.now() + WAIT_MS;
  while (Date.now() < late) {
    seen = (await tell("snapshot")).data?.nodes ?? [];
    const given = seen.map(textOf).find(text => text.includes("press Restart"));
    if (given !== undefined) throw new Error(given);
    const page = inPreview(seen);
    const button = page.find(({ kind, enabled }) => kind === "button" && enabled !== false);
    if (button?.ref !== undefined && page.some(node => shown.test(textOf(node)))) return button;
    await Bun.sleep(POLL_MS);
  }
  throw new Error(`The page never showed ${count}`);
}

async function works(template: string): Promise<void> {
  await tell("open", SAFARI, withQuery(url, `template=${template}`));
  const button = await buttonAt(0);
  await tell("press", `@${button.ref}`);
  await buttonAt(1);
}

let failed = 0;
for (const template of chosen) {
  const start = performance.now();
  const failure = await works(template).then(() => undefined, String);
  const seconds = ((performance.now() - start) / 1000).toFixed(1);
  console.log(`${failure === undefined ? "PASS" : "FAIL"} ${template} on an iPhone (${seconds} s)`);
  if (failure === undefined) continue;
  failed++;
  console.log([failure].concat(seen.map(textOf).filter(Boolean).slice(0, SHOWN)).join("\n  "));
}
// The last project would go on in the background.
await tell("close", SAFARI);
console.log(`\n${chosen.length - failed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);

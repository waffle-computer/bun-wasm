/**
 * Measures how fast Bun starts, loads a project, installs packages and answers requests in a page.
 *
 *   bun tests/speed/run.ts --programs dist/programs [--guests dist] [--against CHECKOUT] [--rounds 5] [--browser chromium] [--output FILE.json]
 *
 * CHECKOUT is another built checkout of this repository. The rounds of both take turns, so that whatever else the
 * computer does meets both. These are measurements and not a test: nothing fails for being slow.
 */
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import * as playwright from "playwright";
import { serveRegistry } from "./registry.ts";
import { measure } from "./work.ts";

const ROOT = resolve(import.meta.dir, "../..");
const RUNTIME = "node_modules/@waffle-os/runtime";
const ENGINES = { chromium: playwright.chromium, firefox: playwright.firefox, webkit: playwright.webkit } as const;
const isEngine = (name: string): name is keyof typeof ENGINES => name in ENGINES;
const SHOWN = 600;

const { values } = parseArgs({
  options: {
    runtime: { type: "string", default: join(ROOT, RUNTIME) },
    programs: { type: "string", default: join(ROOT, "dist/programs") },
    guests: { type: "string", default: join(ROOT, "dist") },
    against: { type: "string" },
    rounds: { type: "string", default: "5" },
    browser: { type: "string", default: "chromium" },
    output: { type: "string" },
  },
});
const { browser: engine, rounds } = values;
if (!isEngine(engine)) throw new Error(`--browser is one of ${Object.keys(ENGINES).join(", ")}`);

interface Version { readonly name: string; readonly url: string; readonly times: Map<string, number[]> }
/** Each checkout brings the page and the server that fit its own code. */
async function version(name: string, root: string, folders: { runtime: string; programs: string; guests: string }): Promise<Version> {
  const { serveSite } = await import(join(root, "tests/browser/site.ts")) as typeof import("../browser/site.ts");
  return { name, url: await serveSite({ ...folders, page: join(root, "tests/speed/page.ts") }), times: new Map() };
}
const versions = [await version("this", ROOT, { runtime: resolve(values.runtime), programs: resolve(values.programs), guests: resolve(values.guests) })];
if (values.against) {
  const root = resolve(values.against);
  versions.unshift(await version("other", root, { runtime: join(root, RUNTIME), programs: join(root, "dist/programs"), guests: join(root, "dist") }));
}

const failures: string[] = [];
const registry = serveRegistry();
const channel = engine === "chromium" ? { channel: "chromium" } : {};
const browser = await ENGINES[engine].launch(channel);
try {
  for (let i = 0; i < Number(rounds) * versions.length; i++) {
    const { name, url, times } = versions[i % versions.length]!;
    const failed = (part: string, error: unknown): void => void failures.push(`${name}, ${part}: ${String(error).slice(0, SHOWN)}`);
    const context = await browser.newContext();
    const note = (what: string, ms: number): void => void times.set(what, (times.get(what) ?? []).concat(ms));
    await measure(await context.newPage(), url, registry, note, failed).catch((error: unknown) => failed("start", error));
    await context.close();
  }
} finally {
  await browser.close();
  registry.stop();
}

const middle = (list: readonly number[]): number => list.toSorted((a, b) => a - b)[Math.floor(list.length / 2)]!;
const rows = versions.flatMap(({ name, times }) => Array.from(times, ([what, list]) => ({ what, version: name, middle: middle(list), times: list })));
for (const { what, version, middle, times } of rows.toSorted((a, b) => a.what.localeCompare(b.what))) {
  const label = versions.length > 1 ? version.padEnd(6) : "";
  console.log(`${what.padEnd(48)} ${label}${middle.toFixed(2).padStart(9)} ms  (${Math.min(...times).toFixed(1)} to ${Math.max(...times).toFixed(1)}, ${times.length} times)`);
}
for (const failure of failures) console.log(`FAILED ${failure}`);
if (values.output) await Bun.write(values.output, `${JSON.stringify({ browser: engine, rows, failures }, null, 2)}\n`);
process.exit(failures.length > 0 ? 1 : 0);

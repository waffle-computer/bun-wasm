/**
 * Runs `tests/fixtures` with the engine that uses the browser's own JavaScript, and `tests/browser/cases`, in a page.
 *
 *   bun tests/browser/run.ts --runtime DIR --programs DIR [--guests dist] [--browser chromium] [--pages 4] [--part 1/3] [--with-skipped] [NAME…]
 *
 * --runtime is the package `@waffle-os/runtime`, and --programs has the programs of the base system with their manifest.
 * A local kit, which BUN_WASM_KIT names, has all three folders. See scripts/local-kit.ts.
 * --part takes every third fixture from the first, so that several runs can share the work.
 * --with-skipped also runs what a browser is known to do otherwise, to find what passes by now.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import * as playwright from "playwright";
import type { Browser, Page } from "playwright";
import { allFixtures, installPackages, needsGc, planOf, reasonToSkip, unknownDifferences, wrongWith } from "./fixtures.ts";
import { localKit } from "../../scripts/local-kit.ts";
import type { FixturePage } from "./page.ts";
import type { FixtureOutcome, FixturePlan } from "./plan.ts";
import { serveSite } from "./site.ts";

const kit = localKit();
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    runtime: { type: "string", default: kit?.runtime ?? "node_modules/@waffle-os/runtime" },
    programs: { type: "string", default: kit?.programs },
    guests: { type: "string", default: kit?.guests ?? "dist" },
    browser: { type: "string", default: "chromium" },
    pages: { type: "string", default: "4" },
    part: { type: "string", default: "1/1" },
    "with-skipped": { type: "boolean", default: false },
  },
});
const ENGINES = { chromium: playwright.chromium, firefox: playwright.firefox, webkit: playwright.webkit } as const;
type EngineName = keyof typeof ENGINES;
const isEngine = (name: string): name is EngineName => name in ENGINES;
/** For the start of a system and the test server, beside the time that a fixture may take. */
const PAGE_MS = 60_000;
const OPEN_MS = 60_000;
const SHOWN_LINES = 60;

const engine = values.browser;
/** Safari doesn't start with an argument that it doesn't know. */
const GC_ARGUMENTS = engine === "chromium" ? ["--js-flags=--expose-gc"] : [];
if (!isEngine(engine)) throw new Error(`--browser is one of ${Object.keys(ENGINES).join(", ")}`);
if (!values.programs) throw new Error("--programs is missing");
const gone = unknownDifferences();
if (gone.length) throw new Error(`differences.ts names cases that don't exist: ${gone.join(", ")}`);

declare const fixtures: FixturePage;

/** Ends with the browser when a fixture must not leave anything behind. */
class Tab {
  private page: Promise<Page> | undefined;
  constructor(private readonly browser: Browser, private readonly url: string) {}

  private async open(): Promise<Page> {
    // Bun takes the zone from its page. The fixtures expect this one, wherever the browser runs.
    const page = await this.browser.newPage({ timezoneId: "UTC" });
    page.on("pageerror", ({ message }) => console.log(`page error: ${message}`));
    page.on("crash", () => console.log("the page has crashed"));
    await page.goto(this.url, { timeout: OPEN_MS });
    await page.waitForFunction(() => "fixtures" in globalThis && crossOriginIsolated, undefined, { timeout: OPEN_MS });
    return page;
  }
  async run(plan: FixturePlan): Promise<FixtureOutcome> {
    this.page ??= this.open();
    const page = await this.page;
    const timer = Promise.withResolvers<never>();
    const id = setTimeout(() => timer.reject(new Error("the page has not answered")), plan.limitMs + PAGE_MS);
    try {
      return await Promise.race([page.evaluate(given => fixtures.run(given), plan), timer.promise]);
    } catch (error) {
      await this.close();
      return { status: String(error), stdout: "", stderr: "", ms: 0, errors: [] };
    } finally {
      clearTimeout(id);
    }
  }
  async close(): Promise<void> {
    const page = await this.page;
    this.page = undefined;
    await page?.close();
  }
}

interface Counts { passed: number; skipped: number; readonly failed: string[] }

async function runAll(plans: FixturePlan[], url: string, scratch: string, launchArguments: string[], counts: Counts): Promise<void> {
  if (plans.length === 0) return;
  const channel = engine === "chromium" ? { channel: "chromium" } : {};
  const browser = await ENGINES[engine as EngineName].launch({ ...channel, args: launchArguments });
  const left = plans.values();
  const work = async (): Promise<void> => {
    const tab = new Tab(browser, url);
    for (const plan of left) {
      const { name } = plan;
      const outcome = await tab.run(plan);
      const wrong = await wrongWith(name, outcome, scratch);
      if (wrong === undefined) counts.passed++;
      else counts.failed.push(name);
      const time = `${Math.round(outcome.ms)} ms`;
      console.log(wrong === undefined ? `PASS ${name} (${time})` : `FAIL ${name} (${time})\n${wrong.split("\n").slice(0, SHOWN_LINES).join("\n")}`);
    }
    await tab.close();
  };
  try {
    await Promise.all(Array.from({ length: Number(values.pages) }, work));
  } finally {
    await browser.close();
  }
}

/** `2/3` is the second, fifth, eighth and so on. Neighbours are alike, so each part gets some of them. */
function partOf(names: readonly string[], part: string): string[] {
  const [, number, of] = /^(\d+)\/(\d+)$/.exec(part) ?? [];
  const first = Number(number) - 1, step = Number(of);
  if (!(first >= 0 && first < step)) throw new Error("--part is the number of a part and how many there are, as in 1/3");
  return names.filter((_, at) => at % step === first);
}

const counts: Counts = { passed: 0, skipped: 0, failed: [] };
const chosen: FixturePlan[] = [];
const reasonHere = (name: string): string | undefined =>
  reasonToSkip(name, engine) ?? (engine !== "chromium" && needsGc(name) ? "only Chromium can force a garbage collection" : undefined);
for (const name of partOf(positionals.length ? positionals : allFixtures(), values.part)) {
  const reason = values["with-skipped"] ? undefined : reasonHere(name);
  if (reason === undefined) {
    installPackages(name);
    chosen.push(planOf(name));
    continue;
  }
  counts.skipped++;
  console.log(`SKIP ${name} (${reason})`);
}
const scratch = await mkdtemp(join(tmpdir(), "bun-wasm-fixtures-"));
try {
  const url = await serveSite({ runtime: resolve(values.runtime), programs: resolve(values.programs), guests: resolve(values.guests) });
  await runAll(chosen.filter(({ name }) => !needsGc(name)), url, scratch, [], counts);
  await runAll(chosen.filter(({ name }) => needsGc(name)), url, scratch, GC_ARGUMENTS, counts);
} finally {
  await rm(scratch, { recursive: true });
}
console.log(`\n${counts.passed} passed, ${counts.failed.length} failed, ${counts.skipped} skipped`);
if (counts.failed.length) console.log(`failed: ${counts.failed.join(" ")}`);
if (chosen.length === 0) console.log("nothing has run");
process.exit(counts.failed.length || chosen.length === 0 ? 1 : 0);

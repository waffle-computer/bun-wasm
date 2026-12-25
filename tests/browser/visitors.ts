/**
 * Runs the cases of a built page in a browser, each with a browser profile of its own.
 *
 *   bun tests/browser/<page>/run.ts [--site DIST] [--browser chromium] [--tabs 3] [NAME…]
 *
 * A NAME is part of a case's name.
 */
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import * as playwright from "playwright";
import type { Browser, BrowserContext, Page } from "playwright";

export interface VisitorCases<V> {
  /** The folder of the built page, when `--site` names no other. */
  readonly site: string;
  readonly visit: (context: BrowserContext, url: string) => V;
  readonly cases: Readonly<Record<string, (visit: V) => Promise<void>>>;
  /** Longer than any case takes, so that only a hang meets it. */
  readonly caseMs: number;
}
interface Reporting { report(): Promise<string> }
const ENGINES = { chromium: playwright.chromium, firefox: playwright.firefox, webkit: playwright.webkit } as const;
const isEngine = (name: string): name is keyof typeof ENGINES => name in ENGINES;

/** What a terminal of the page shows, with all that has scrolled away. `name` is the page's global that has it as `term`. */
export function terminalText(page: Page, name: "playground" | "sandbox"): Promise<string> {
  return page.evaluate(async global => {
    const { term } = Reflect.get(globalThis, global) as { term: import("@xterm/xterm").Terminal };
    await new Promise<void>(done => term.write("", done));
    const { active } = term.buffer;
    const rows = Array.from({ length: active.length }, (_, y) => active.getLine(y)!);
    return rows.reduce((text, row) => `${text}${row.isWrapped ? "" : "\n"}${row.translateToString(true)}`, "").trimEnd();
  }, name);
}

/** Starts the server that `bun run preview` starts, and answers its address. */
async function serve(site: string) {
  const server = Bun.spawn([process.execPath, join(import.meta.dir, "../../web/serve.ts")], {
    env: { ...process.env, ROOT: resolve(site), PORT: "0" }, stdout: "pipe", stderr: "inherit",
  });
  const { value } = await server.stdout.getReader().read();
  const [url] = /http:\/\/\S+/.exec(new TextDecoder().decode(value)) ?? [];
  if (!url) throw new Error("web/serve.ts did not start");
  return { url, stop: () => server.kill() };
}

export async function runCases<V extends Reporting>({ site, visit, cases, caseMs }: VisitorCases<V>): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      site: { type: "string", default: site },
      browser: { type: "string", default: "chromium" },
      tabs: { type: "string", default: "3" },
    },
  });
  const { browser: engine } = values;
  if (!isEngine(engine)) throw new Error(`--browser is one of ${Object.keys(ENGINES).join(", ")}`);
  const chosen = Object.entries(cases).filter(([name]) => positionals.length === 0 || positionals.some(part => name.includes(part)));
  if (chosen.length === 0) throw new Error(`No case is called ${positionals.join(" or ")}`);

  /** Answers what went wrong. */
  async function failureOf(browser: Browser, url: string, run: (visit: V) => Promise<void>): Promise<string | undefined> {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const visitor = visit(context, url);
    const late = Promise.withResolvers<never>();
    const timer = setTimeout(() => late.reject(new Error(`no end after ${caseMs} ms`)), caseMs);
    try {
      await Promise.race([run(visitor), late.promise]);
      return undefined;
    } catch (error) {
      return `${error instanceof Error ? error.stack : String(error)}\n${await visitor.report()}`;
    } finally {
      clearTimeout(timer);
      await context.close();
    }
  }

  const server = await serve(values.site);
  const browser = await ENGINES[engine].launch({ headless: true, ...(engine === "chromium" && { channel: "chromium" }) });
  const failed: string[] = [];
  const waiting = chosen.values();
  try {
    await Promise.all(Array.from({ length: Number(values.tabs) }, async () => {
      for (const [name, run] of waiting) {
        const start = performance.now();
        const failure = await failureOf(browser, server.url, run);
        const ms = Math.round(performance.now() - start);
        console.log(`${failure === undefined ? "PASS" : "FAIL"} ${name} (${ms} ms)${failure === undefined ? "" : `\n${failure}`}`);
        if (failure !== undefined) failed.push(name);
      }
    }));
  } finally {
    await browser.close();
    server.stop();
  }
  console.log(`\n${engine}: ${chosen.length - failed.length} passed, ${failed.length} failed`);
  process.exit(failed.length > 0 ? 1 : 0);
}

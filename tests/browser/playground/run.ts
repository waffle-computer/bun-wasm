/**
 * Uses the built playground as a visitor does, in a browser.
 *
 *   bun tests/browser/playground/run.ts [--site web/dist] [--browser chromium] [--tabs 3] [NAME…]
 *
 * A NAME is part of a case's name. Each case has a browser profile of its own.
 */
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import * as playwright from "playwright";
import type { Browser } from "playwright";
import { cases } from "./cases.ts";
import { Visit } from "./visit.ts";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    site: { type: "string", default: "web/dist" },
    browser: { type: "string", default: "chromium" },
    tabs: { type: "string", default: "3" },
  },
});
const ENGINES = { chromium: playwright.chromium, firefox: playwright.firefox, webkit: playwright.webkit } as const;
const isEngine = (name: string): name is keyof typeof ENGINES => name in ENGINES;
const CASE_MS = 180_000;
const { browser: engine } = values;
if (!isEngine(engine)) throw new Error(`--browser is one of ${Object.keys(ENGINES).join(", ")}`);

/** Starts the server that `bun run preview` starts, and answers its address. */
async function serve(site: string) {
  const server = Bun.spawn([process.execPath, join(import.meta.dir, "../../../web/serve.ts")], {
    env: { ...process.env, ROOT: resolve(site), PORT: "0" }, stdout: "pipe", stderr: "inherit",
  });
  const { value } = await server.stdout.getReader().read();
  const [url] = /http:\/\/\S+/.exec(new TextDecoder().decode(value)) ?? [];
  if (!url) throw new Error("web/serve.ts did not start");
  return { url, stop: () => server.kill() };
}

/** Answers what went wrong. */
async function failureOf(browser: Browser, url: string, run: (visit: Visit) => Promise<void>): Promise<string | undefined> {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const visit = new Visit(context, url);
  const late = Promise.withResolvers<never>();
  const timer = setTimeout(() => late.reject(new Error(`no end after ${CASE_MS} ms`)), CASE_MS);
  try {
    await Promise.race([run(visit), late.promise]);
    return undefined;
  } catch (error) {
    return `${error instanceof Error ? error.stack : String(error)}\n${await visit.report()}`;
  } finally {
    clearTimeout(timer);
    await context.close();
  }
}

const chosen = Object.entries(cases).filter(([name]) => positionals.length === 0 || positionals.some(part => name.includes(part)));
if (chosen.length === 0) throw new Error(`No case is called ${positionals.join(" or ")}`);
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

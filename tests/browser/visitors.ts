/**
 * Runs the cases of a built page in a browser, each with a browser profile of its own.
 *
 *   bun tests/browser/<page>/run.ts [--site DIST] [--browser chromium] [--tabs 3] [--public] [--with-skipped] [NAME…]
 *
 * A NAME is part of a case's name. The page is at `localhost`, and its previews are under it, which makes them another site.
 * With `--public` they are parts of one site with a name of its own, over HTTPS, as the published pages are.
 * `--with-skipped` also runs what is known to fail, to find what passes by now.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import * as playwright from "playwright";
import type { BrowserContext, BrowserContextOptions, LaunchOptions, Page } from "playwright";
import type { Sandbox } from "../../sandbox/src/sandbox.ts";
import { byCase, type Difference } from "./differences.ts";

export interface VisitorCases<V> {
  /** The folder of the built page, when `--site` names no other. */
  readonly site: string;
  /** `url` is where the page is, and can have a query. */
  readonly visit: (context: BrowserContext, url: string) => V;
  readonly cases: Readonly<Record<string, (visit: V) => Promise<void>>>;
  /** What is known to fail, and why. A reason that waits for a repair names it. */
  readonly skips?: readonly Difference[];
  /** Longer than any case takes, so that only a hang meets it. */
  readonly caseMs: number;
}
interface Reporting { report(): Promise<string> }
const ENGINES = { chromium: playwright.chromium, firefox: playwright.firefox, webkit: playwright.webkit } as const;
type Engine = keyof typeof ENGINES;
const isEngine = (name: string): name is Engine => name in ENGINES;
/** No dev server takes it for this computer, and nobody can own it. */
const PUBLIC_DOMAIN = "bunwasm-preview.test";
const HTTPS_PORT = "443";

/** `url` with the parameters of `query` added to its own. */
export function withQuery(url: string, query: string): string {
  const whole = new URL(url);
  for (const [name, value] of new URLSearchParams(query)) whole.searchParams.set(name, value);
  return whole.href;
}

/** What a terminal of the page shows, with all that has scrolled away. `name` is the page's global that has it as `term`. */
export function terminalText(page: Page, name: "playground" | "sandbox"): Promise<string> {
  return page.evaluate(async global => {
    const { term } = Reflect.get(globalThis, global) as { term: NonNullable<Sandbox["term"]> };
    await new Promise<void>(done => term.write("", done));
    const { active } = term.buffer;
    const rows = Array.from({ length: active.length }, (_, y) => active.getLine(y)!);
    return rows.reduce((text, row) => `${text}${row.isWrapped ? "" : "\n"}${row.translateToString(true)}`, "").trimEnd();
  }, name);
}

interface Served {
  readonly url: string;
  readonly launch: LaunchOptions;
  stop(): Promise<void>;
}
/** Starts the server that `bun run preview` starts, and answers its address. */
async function serve(site: string, env: Readonly<Record<string, string>> = {}): Promise<{ url: string; stop: () => void }> {
  const server = Bun.spawn([process.execPath, join(import.meta.dir, "../../web/serve.ts")], {
    env: { ...process.env, ROOT: resolve(site), PORT: "0", ...env }, stdout: "pipe", stderr: "inherit",
  });
  const { value } = await server.stdout.getReader().read();
  const [url] = /https?:\/\/\S+/.exec(new TextDecoder().decode(value)) ?? [];
  if (!url) throw new Error("web/serve.ts did not start");
  return { url, stop: () => server.kill() };
}
/**
 * Playwright switches off that Chromium gives a frame of another site a storage of its own, and doesn't ask for it in
 * Firefox. A visitor's browser does it. Chromium reads only the last list of what is off, so the rest of the list is here again.
 */
const PARTITIONED: Readonly<Record<Engine, LaunchOptions>> = {
  chromium: { channel: "chromium", args: ["--disable-features=HttpsUpgrades,HttpsFirstBalancedModeAutoEnable,MediaRouter,OptimizationHints,PaintHolding,Translate"] },
  firefox: { firefoxUserPrefs: { "network.cookie.cookieBehavior": 5 } },
  webkit: {},
};
async function serveLocally(site: string, engine: Engine): Promise<Served> {
  const { url, stop } = await serve(site);
  return { url, launch: PARTITIONED[engine], stop: async () => stop() };
}
/** Only Chromium takes a made-up name for this server, and a certificate that nobody has signed. */
async function servePublicly(site: string): Promise<Served> {
  const scratch = await mkdtemp(join(tmpdir(), "bun-wasm-certificate-"));
  const [TLS_CERT, TLS_KEY] = ["certificate.pem", "key.pem"].map(name => join(scratch, name)) as [string, string];
  // Written into the command, the star would be a pattern for the shell.
  const names = `subjectAltName=DNS:*.${PUBLIC_DOMAIN}`;
  await Bun.$`openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 2 -keyout ${TLS_KEY} -out ${TLS_CERT} -subj /CN=${PUBLIC_DOMAIN} -addext ${names}`.quiet();
  const { url, stop } = await serve(site, { TLS_CERT, TLS_KEY, PREVIEW_ORIGIN_HOST: PUBLIC_DOMAIN, PREVIEW_IDE_HOSTS: `bun.${PUBLIC_DOMAIN}`, PREVIEW_PUBLIC_PORT: HTTPS_PORT });
  const { args = [] } = PARTITIONED.chromium;
  return {
    url: `https://bun.${PUBLIC_DOMAIN}/?preview-origin=${PUBLIC_DOMAIN}`,
    launch: { ...PARTITIONED.chromium, args: args.concat(`--host-resolver-rules=MAP *.${PUBLIC_DOMAIN} 127.0.0.1:${new URL(url).port}`, "--ignore-certificate-errors") },
    stop: () => { stop(); return rm(scratch, { recursive: true }); },
  };
}

/** Where each visitor gets a profile that nobody had before. */
interface Profiles {
  open(): Promise<BrowserContext>;
  stop(): Promise<void>;
}
async function profilesInMemory(engine: Engine, launch: LaunchOptions, options: BrowserContextOptions): Promise<Profiles> {
  const browser = await ENGINES[engine].launch({ headless: true, ...launch });
  return { open: () => browser.newContext(options), stop: () => browser.close() };
}
/** WebKit lets a page keep files only when its profile is on disk. */
async function profilesOnDisk(engine: Engine, launch: LaunchOptions, options: BrowserContextOptions): Promise<Profiles> {
  const scratch = await mkdtemp(join(tmpdir(), "bun-wasm-profiles-"));
  return {
    open: async () => ENGINES[engine].launchPersistentContext(await mkdtemp(join(scratch, "profile-")), { headless: true, ...launch, ...options }),
    stop: () => rm(scratch, { recursive: true }),
  };
}

export async function runCases<V extends Reporting>({ site, visit, cases, skips = [], caseMs }: VisitorCases<V>): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      site: { type: "string", default: site },
      browser: { type: "string", default: "chromium" },
      tabs: { type: "string", default: "3" },
      public: { type: "boolean", default: false },
      "with-skipped": { type: "boolean", default: false },
    },
  });
  const { browser: engine } = values;
  if (!isEngine(engine)) throw new Error(`--browser is one of ${Object.keys(ENGINES).join(", ")}`);
  if (values.public && engine !== "chromium") throw new Error("--public needs Chromium");
  const gone = skips.flatMap(skip => skip.cases).filter(name => !Object.hasOwn(cases, name));
  if (gone.length > 0) throw new Error(`Skipped, but no case has this name: ${gone.join(", ")}`);
  const named = Object.entries(cases).filter(([name]) => positionals.length === 0 || positionals.some(part => name.includes(part)));
  if (named.length === 0) throw new Error(`No case is called ${positionals.join(" or ")}`);
  const reasons = byCase(values["with-skipped"] ? [] : skips);
  const chosen = named.filter(([name]) => !reasons.has(name));
  for (const [name] of named) if (reasons.has(name)) console.log(`SKIP ${name} (${reasons.get(name)})`);
  if (chosen.length === 0) throw new Error("Every case with this name is skipped");

  /** Answers what went wrong. */
  async function failureOf(profiles: Profiles, url: string, run: (visit: V) => Promise<void>): Promise<string | undefined> {
    const context = await profiles.open();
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

  const server = await (values.public ? servePublicly(values.site) : serveLocally(values.site, engine));
  const profilesOf = engine === "webkit" ? profilesOnDisk : profilesInMemory;
  const profiles = await profilesOf(engine, server.launch, { viewport: { width: 1280, height: 800 }, ignoreHTTPSErrors: values.public });
  const failed: string[] = [];
  const waiting = chosen.values();
  try {
    await Promise.all(Array.from({ length: Number(values.tabs) }, async () => {
      for (const [name, run] of waiting) {
        const start = performance.now();
        const failure = await failureOf(profiles, server.url, run);
        const ms = Math.round(performance.now() - start);
        console.log(`${failure === undefined ? "PASS" : "FAIL"} ${name} (${ms} ms)${failure === undefined ? "" : `\n${failure}`}`);
        if (failure !== undefined) failed.push(name);
      }
    }));
  } finally {
    await profiles.stop();
    await server.stop();
  }
  console.log(`\n${engine}${values.public ? " at a public name" : ""}: ${chosen.length - failed.length} passed, ${failed.length} failed, ${named.length - chosen.length} skipped`);
  process.exit(failed.length > 0 ? 1 : 0);
}

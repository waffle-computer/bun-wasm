/** What is measured in one page of a new browser profile. */
import { join } from "node:path";
import type { Page } from "playwright";
import { HOME, type Ran, type SpeedPage } from "./contract.ts";
import { packages, type Registry } from "./registry.ts";

declare const speed: SpeedPage;

const PROGRAMS = join(import.meta.dir, "programs");
const MODULES = 600;
const SUM = MODULES * (MODULES - 1) / 2;
/** Often enough for a middle that one slow start doesn't move. */
const TIMES = 8;
const SHOWN = 1500;
/** Longer than any of it takes, so that only a hang meets it. */
const LONGEST_MS = 90_000;
const APP = `${HOME}/install`;

export type Note = (what: string, ms: number) => void;
export type Failed = (part: string, error: unknown) => void;

class Visit {
  constructor(private readonly page: Page, private readonly url: string) {}

  /** Answers how long it took until a program can be started. */
  async open(): Promise<number> {
    const start = performance.now();
    await this.page.goto(this.url);
    await this.page.waitForFunction(() => "speed" in globalThis, undefined, { timeout: LONGEST_MS });
    return performance.now() - start;
  }
  write(path: string, text: string): Promise<void> {
    return this.page.evaluate(([path, text]) => speed.write(path, text), [path, text] as const);
  }
  async bun(args: readonly string[], wanted = /^/): Promise<Ran> {
    const late = Promise.withResolvers<never>();
    const command = `bun ${args.join(" ")}`;
    const timer = setTimeout(() => late.reject(new Error(`${command} has not ended after ${LONGEST_MS} ms`)), LONGEST_MS);
    try {
      const ran = await Promise.race([this.page.evaluate(given => speed.bun(given), args), late.promise]);
      if (ran.status === 0 && wanted.test(ran.output)) return ran;
      throw new Error(`${command}: status ${ran.status}\n${ran.output.slice(-SHOWN)}`);
    } finally {
      clearTimeout(timer);
    }
  }
  /** Runs one of `programs/`. */
  async program(name: string, ...args: readonly string[]): Promise<string> {
    const path = `${HOME}/${name}.ts`;
    await this.write(path, await Bun.file(join(PROGRAMS, `${name}.ts`)).text());
    return (await this.bun([path].concat(args))).output;
  }
}

async function starts(visit: Visit, note: Note): Promise<void> {
  for (let i = 0; i < TIMES; i++) note("bun -e 1, warm", (await visit.bun(["-e", "1"])).ms);
}
async function modules(visit: Visit, note: Note): Promise<void> {
  await visit.program("project", String(MODULES));
  const wanted = new RegExp(`^${SUM}$`, "m");
  for (let i = 0; i < TIMES; i++) note(`a project of ${MODULES} modules`, (await visit.bun([`${HOME}/many/index.ts`], wanted)).ms);
}
async function calls(visit: Visit, note: Note): Promise<void> {
  const costs = JSON.parse(await visit.program("calls")) as Record<string, number>;
  for (const [name, us] of Object.entries(costs)) note(`1000 times: ${name}`, us);
}
async function server(visit: Visit, note: Note): Promise<void> {
  await visit.write(`${HOME}/server.ts`, await Bun.file(join(PROGRAMS, "server.ts")).text());
  const answers = JSON.parse(await visit.program("client")) as Record<string, number>;
  for (const [name, ms] of Object.entries(answers)) note(`server: ${name}`, ms);
}
async function install(visit: Visit, note: Note, registry: Registry): Promise<void> {
  const dependencies = Object.fromEntries(packages.map(name => [name, "1.0.0"]));
  await visit.bun(["-e", `require("node:fs").mkdirSync("${APP}", { recursive: true })`]);
  await visit.write(`${APP}/package.json`, JSON.stringify({ name: "app", dependencies }));
  await visit.write(`${APP}/bunfig.toml`, `[install]\nregistry = "${registry.url}"\n`);
  const command = ["install", "--cwd", APP], wanted = new RegExp(`${packages.length} packages installed`);
  note(`bun install, ${packages.length} packages, empty cache`, (await visit.bun(command, wanted)).ms);
  await visit.bun(["-e", `require("node:fs").rmSync("${APP}/node_modules", { recursive: true })`]);
  note(`bun install, ${packages.length} packages, from the cache`, (await visit.bun(command, wanted)).ms);
}
async function reload(visit: Visit, note: Note): Promise<void> {
  const ready = await visit.open(), { ms } = await visit.bun(["-e", "1"]);
  note("bun -e 1, first after a reload", ms);
  note("from a reload to the end of bun -e 1", ready + ms);
}

/** A part that fails doesn't hide the others. */
export async function measure(page: Page, url: string, registry: Registry, note: Note, failed: Failed): Promise<void> {
  const visit = new Visit(page, url);
  const ready = await visit.open(), first = await visit.bun(["-e", "1"]);
  note("ready to start a program", ready);
  note("bun -e 1, first of a new visitor", first.ms);
  note("from opening the page to the end of bun -e 1", ready + first.ms);
  for (const part of [starts, modules, calls, install, server, reload]) {
    await part(visit, note, registry).catch((error: unknown) => failed(part.name, error));
  }
}

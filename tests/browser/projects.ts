/**
 * The real projects that have to work in a page: what each step has to show, what it showed the last time that it
 * ran on the page side before this one, and the case that runs it now: a name of `sandbox/cases.ts`, or a folder of
 * `projects/` with `project-` before it. A step without a case says so at the end of each run, and a case of a step
 * with `stops` is known to fail.
 *
 * The results before December 2026 are from the page side that ran Bun before it was a program of the kernel.
 */
import { templates } from "../../sandbox/src/template-catalog.ts";

export interface Step {
  readonly name: string;
  readonly shows: string;
  /** The day of the last run and what came of it. A step without one has never run in a browser. */
  readonly last?: Result;
  /** The name of the case that runs it now. */
  readonly case?: string;
  /** What stops it now. */
  readonly stops?: string;
}
interface Result { readonly on: string; readonly passed: boolean; readonly why?: string }
export interface Project {
  readonly name: string;
  readonly versions: string;
  readonly steps: readonly Step[];
}

const passed = (on: string): Result => ({ on, passed: true });
const failed = (on: string, why?: string): Result => ({ on, passed: false, ...(why === undefined ? {} : { why }) });
const PACKAGES = "2026-10-16", FIRST_TABLE = "2026-10-17", ALL_PRODUCTS = "2026-10-26", NEXT_ACCEPTANCE = "2026-10-29", ALL_STARTERS = "2026-11-23", RELAY = "2026-12-03";
const EARLIER_STEP = "the step before it failed";

/** The cases for a project in the sandbox. The second one builds it and uses what was built. */
const inDevelopment = (name: string): string => `shows and updates ${name}`;
const afterBuild = (name: string): string => `builds and serves ${name}`;
const inPage = (name: string): string => `project-${name}`;

const BUILDS = "ends with 0 and writes its output";
const SERVES_BUILD = "serves what was built, and its button counts";

/** For a step that has never run in a browser. */
const NEVER = {};
/** A template of the sandbox. `production` is what its build and its production server showed. */
function starter(id: string, versions: string, production: Pick<Step, "last"> = { last: passed(ALL_STARTERS) }, more: readonly Step[] = []): Project {
  if (!templates.some(template => template.id === id)) throw new Error(`The sandbox has no template ${id}`);
  return {
    name: id, versions,
    steps: [
      { name: "dev", shows: "installs, serves its page, counts a click and shows an edit", last: passed(ALL_STARTERS), case: inDevelopment(id) },
      { name: "build", shows: BUILDS, ...production, case: afterBuild(id) },
      { name: "start", shows: SERVES_BUILD, ...production, case: afterBuild(id) },
      ...more,
    ],
  };
}

const REQUESTS = "sets a header in a middleware, answers a path with a query, and rejects a bad path, a missing query and an unknown route";
function server(name: string, versions: string): Project {
  return { name, versions, steps: [{ name: "requests", shows: REQUESTS, last: passed(ALL_PRODUCTS), case: inPage(name) }] };
}
function vite(name: string, versions: string): Project {
  return {
    name, versions: `Vite 7.1.12, ${versions}`,
    steps: [
      { name: "dev", shows: "serves its page, counts a click and shows an edit", last: passed(ALL_PRODUCTS), case: inDevelopment(name) },
      { name: "build", shows: BUILDS, last: passed(ALL_PRODUCTS), case: afterBuild(name) },
      { name: "preview", shows: SERVES_BUILD, last: passed(ALL_PRODUCTS), case: afterBuild(name) },
    ],
  };
}

const NEXT_VERSIONS = {
  16: "Next.js 16.4.3, React 19.2.0",
  15: "Next.js 15.5.6, React 19.2.0",
  14: "Next.js 14.2.33, React 18.3.1",
} as const;
/** `dev` is what its dev server showed. No build of them ended. */
function next(major: keyof typeof NEXT_VERSIONS, variant: string, shows: string, dev: Result = failed(ALL_PRODUCTS)): Project {
  const last = failed(ALL_PRODUCTS, dev.passed ? undefined : EARLIER_STEP);
  const name = `next-${major}-${variant}`;
  return {
    name, versions: NEXT_VERSIONS[major],
    steps: [
      { name: "dev", shows: `${shows}, and an edit`, last: dev, case: inDevelopment(name) },
      { name: "build", shows: BUILDS, last, case: afterBuild(name) },
      { name: "start", shows, last: failed(ALL_PRODUCTS, EARLIER_STEP), case: afterBuild(name) },
    ],
  };
}
const APP = "shows a page of the App Router, a route with a query, a middleware's header and a server action";
const PARTIAL = "shows a page of which a part comes later (partial prerendering)";
const PAGES = "shows a page of the Pages Router, one rendered for each request, one that is made again, and a middleware's header";
const EXPORTED = "shows a page exported as plain files";

export const projects: readonly Project[] = [
  starter("next", "Next.js 15.5.6, React 19.1.1"),
  // Its production server has only been checked as source.
  starter("next-app", "Next.js 15.5.6, React 19.1.1", NEVER),
  starter("nuxt", "Nuxt 3.19.3, Vue 3.5.22"),
  starter("sveltekit", "SvelteKit 2.43.1, Svelte 5.39.11, Vite 7.1.12"),
  starter("astro", "Astro 5.14.1"),
  starter("react-router", "React Router 7.9.4, React 19.1.1, Vite 7.1.12"),
  starter("solidstart", "SolidStart 1.3.2, Solid 1.9.11, Vite 7.3.1"),
  starter("tanstack-start", "TanStack Start 1.131.2, React 19.1.1, Vite 7.1.12"),
  starter("angular", "Angular 20.3.7"),
  starter("qwik", "Qwik 1.17.2, Vite 7.1.12"),
  starter("vite-react", "Vite 8.3.5, React 19.3.1"),
  starter("vite-vue", "Vite 7.1.12, Vue 3.5.22"),
  starter("vite-svelte", "Vite 7.1.12, Svelte 5.39.11"),
  // Its build last ran with Vite 7.1.12.
  starter("vanilla", "Vite 8.3.5", { last: passed(ALL_PRODUCTS) }),
  starter("hono", "Hono 4.10.2", undefined, [{ name: "requests", shows: REQUESTS, last: passed(ALL_PRODUCTS), case: inPage("hono") }]),

  server("express", "Express 5.1.0"),
  server("fastify", "Fastify 5.6.1"),
  server("koa", "Koa 3.0.1, @koa/router 14.0.0"),
  server("elysia", "Elysia 1.4.13"),
  {
    name: "nestjs", versions: "NestJS 11.1.7, its command line 11.0.10",
    steps: [
      { name: "dev", shows: REQUESTS, last: passed(ALL_PRODUCTS), case: inPage("nestjs") },
      { name: "build", shows: "`nest build` writes dist/main.js", last: passed(ALL_PRODUCTS), case: inPage("nestjs") },
      { name: "start", shows: `from dist/main.js, ${REQUESTS}`, last: passed(ALL_PRODUCTS), case: inPage("nestjs") },
    ],
  },
  {
    name: "next-to-five-servers", versions: "Next.js 15.5.6, Express 5.1.0, Koa 3.0.1, Fastify 5.6.1, Hono 4.10.2, Elysia 1.4.13",
    steps: [{ name: "dev", shows: "one program with six listeners, of which Next.js passes requests on to the other five", last: failed("2026-10-21", "the install ran out of room"), case: inDevelopment("next-to-five-servers") }],
  },

  vite("vite-solid", "Solid 1.9.9"),
  vite("vite-preact", "Preact 10.27.2"),
  {
    name: "vinext", versions: "vinext 1.4.0, Vite 8.3.4, React 19.3.1",
    steps: [
      { name: "dev", shows: "a page rendered on the server, a counter, an edit and a reload", last: failed(NEXT_ACCEPTANCE, "node:util had no parseEnv"), case: inDevelopment("vinext") },
      { name: "build", shows: BUILDS, last: failed(NEXT_ACCEPTANCE, "node:util had no parseEnv"), case: afterBuild("vinext") },
      { name: "start", shows: SERVES_BUILD, last: failed(NEXT_ACCEPTANCE, EARLIER_STEP), case: afterBuild("vinext") },
    ],
  },

  {
    name: "drizzle", versions: "Drizzle ORM 0.44.6, Drizzle Kit 0.31.5",
    steps: [
      { name: "generate", shows: "writes a migration from a schema", last: passed(ALL_PRODUCTS), case: inPage("drizzle") },
      { name: "migrate", shows: "makes the table in a file of bun:sqlite", last: passed(ALL_PRODUCTS), case: inPage("drizzle") },
      { name: "query", shows: "inserts, updates and reads a row", last: passed(ALL_PRODUCTS), case: inPage("drizzle") },
      { name: "reject", shows: "rejects a second row with the same unique key", last: passed(ALL_PRODUCTS), case: inPage("drizzle") },
    ],
  },
  {
    name: "typescript", versions: "TypeScript 5.9.3",
    steps: [
      { name: "check", shows: "`tsc --noEmit` accepts a right program", last: passed(ALL_PRODUCTS), case: inPage("typescript") },
      { name: "reject", shows: "names the place of a type error and ends with an error", last: passed(ALL_PRODUCTS), case: inPage("typescript") },
      { name: "build", shows: "writes JavaScript that runs", last: passed(ALL_PRODUCTS), case: inPage("typescript") },
    ],
  },
  {
    name: "eslint", versions: "ESLint 9.38.0, @typescript-eslint/parser 8.46.1",
    steps: [
      { name: "lint", shows: "accepts a TypeScript file", last: passed(ALL_PRODUCTS), case: inPage("eslint") },
      { name: "reject", shows: "names the rule that a file breaks and ends with 1", last: passed(ALL_PRODUCTS), case: inPage("eslint") },
    ],
  },
  {
    name: "prettier", versions: "Prettier 3.6.2",
    steps: [{ name: "check", shows: "`--check` says that all files are formatted", last: passed(FIRST_TABLE), case: inPage("prettier") }],
  },
  {
    name: "vitest", versions: "Vitest 3.2.4, Vite 7.1.12",
    steps: [
      { name: "test", shows: "2 tests pass in a child", last: failed(ALL_PRODUCTS), case: inPage("vitest") },
      { name: "threads", shows: "2 tests pass in a thread", last: failed(ALL_PRODUCTS), case: inPage("vitest") },
      { name: "reject", shows: "a test that fails is named and ends the run with 1", last: passed(ALL_PRODUCTS), case: inPage("vitest") },
    ],
  },
  {
    name: "prisma", versions: "Prisma 6.17.1",
    steps: [
      { name: "generate", shows: "checks a schema, rejects a wrong one and writes the client", last: failed(ALL_PRODUCTS, "there was no node:stream/consumers"), case: inPage("prisma") },
      { name: "query", shows: "makes the tables, writes and reads a row and rejects a second one with the same unique key", last: failed(ALL_PRODUCTS, EARLIER_STEP), case: inPage("prisma") },
    ],
  },

  {
    name: "esbuild", versions: "esbuild-wasm 0.25.12, asked for as esbuild",
    steps: [
      { name: "api", shows: "transforms, bundles, builds again after a change, runs plugins and rejects wrong syntax", last: passed(PACKAGES), case: inPage("esbuild") },
      { name: "sync", shows: "the four synchronous calls", last: passed(PACKAGES), case: inPage("esbuild") },
      { name: "watch", shows: "builds again after an edit", last: passed(PACKAGES), case: inPage("esbuild") },
      { name: "command", shows: "its command line writes a bundle", last: passed(PACKAGES), case: inPage("esbuild") },
    ],
  },
  {
    name: "rollup", versions: "@rollup/wasm-node 4.64.7, asked for as rollup",
    steps: [{ name: "api", shows: "parses Unicode, rejects wrong syntax, hashes and writes a bundle", last: passed(PACKAGES), case: inPage("rollup") }],
  },
  {
    name: "oxc", versions: "oxc-parser, oxc-transform and oxc-minify 0.94.0",
    steps: [{ name: "api", shows: "each package and its WebAssembly binding parse, transform and shorten a file, and two calls do it on a thread", ...NEVER, case: inPage("oxc") }],
  },
  {
    name: "pg-through-a-relay", versions: "pg 8.16.3, PostgreSQL 17.2",
    steps: [
      { name: "tls", shows: "200,000 rows over TLS, an error and the next query, and a wrong password, certificate and host", last: passed(RELAY) },
      { name: "https", shows: "downloads and uploads up to 64 MiB, eight at once, a redirect, and a connection that is refused or stays silent", last: passed(RELAY) },
    ],
  },

  next(16, "app", APP), next(16, "app-ppr", PARTIAL), next(16, "app-static", EXPORTED),
  next(16, "pages", PAGES, failed(ALL_PRODUCTS, "its page came, the edit didn't")), next(16, "pages-static", EXPORTED),
  next(15, "app", APP), next(15, "app-ppr", PARTIAL), next(15, "app-static", EXPORTED),
  next(15, "pages", PAGES, failed(ALL_PRODUCTS, "one of its four requests")), next(15, "pages-static", EXPORTED, passed(ALL_PRODUCTS)),
  next(14, "app", APP), next(14, "app-static", EXPORTED),
  next(14, "pages", PAGES), next(14, "pages-static", EXPORTED, passed(ALL_PRODUCTS)),
  {
    name: "next-acceptance", versions: NEXT_VERSIONS[16],
    steps: [
      { name: "dev", shows: "streams, actions, redirects, error pages and 30 edits that are taken back", last: failed(NEXT_ACCEPTANCE, "it ran out of memory"), case: inDevelopment("next-acceptance") },
      { name: "build", shows: BUILDS, last: failed(NEXT_ACCEPTANCE, EARLIER_STEP), case: afterBuild("next-acceptance") },
      { name: "start", shows: "the same requests as dev", last: failed(NEXT_ACCEPTANCE, EARLIER_STEP), case: afterBuild("next-acceptance") },
    ],
  },
];

/** Why the cases that are known to fail do so, by their names. */
export const knownFailures: ReadonlyMap<string, string> = new Map(projects.flatMap(({ steps }) => steps)
  .flatMap(({ case: name, stops }) => name !== undefined && stops !== undefined ? [[name, stops] as const] : []));

const count = (n: number, one: string): string => `${n} ${one}${n === 1 ? "" : "s"}`;
const worked = (steps: readonly Step[]): boolean => steps.every(({ last }) => last?.passed === true);

/** What no case runs yet, for the end of a run. `cases` are the names of all cases of both kinds, and a step that names another one is a mistake. */
export function notRunYet(cases: ReadonlySet<string>): string {
  const unknown = projects.flatMap(({ steps }) => steps).filter(step => step.case !== undefined && !cases.has(step.case));
  if (unknown.length > 0) throw new Error(`There is no case "${unknown.map(step => step.case).join('", "')}"`);

  const open = projects.map(({ name, steps }) => ({ name, all: steps.length, steps: steps.filter(step => step.case === undefined) })).filter(({ steps }) => steps.length > 0);
  const whole = open.filter(({ all, steps }) => steps.length === all);
  const partly = open.filter(({ all, steps }) => steps.length < all);
  const names = (list: typeof open): string => list.map(({ name }) => name).join(", ");
  const bySteps = Map.groupBy(partly, ({ steps }) => steps.map(({ name }) => name).join(", "));
  return [
    `Not run yet: ${whole.length} of ${count(projects.length, "project")}, and ${count(partly.flatMap(({ steps }) => steps).length, "step")} of ${partly.length} others`,
    `  worked at their last run: ${names(whole.filter(({ steps }) => worked(steps)))}`,
    `  did not, or never ran: ${names(whole.filter(({ steps }) => !worked(steps)))}`,
    ...Array.from(bySteps, ([steps, list]) => `  only ${steps} of ${names(list)}`),
  ].join("\n");
}

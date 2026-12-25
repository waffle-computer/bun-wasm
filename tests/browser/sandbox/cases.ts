import assert from "node:assert/strict";
import { templates } from "../../../sandbox/src/template-catalog.ts";
import { type App, apps } from "./apps.ts";
import type { Tab, Visit } from "./visit.ts";

type Case = (visit: Visit) => Promise<void>;
const HOME = "/home/user";
const EDITED = "Changed in the editor";
/** Their frameworks change a component in the running page, which keeps its count. */
const HOT = new Set(["vite-react", "next", "next-app", "vite-vue"]);

async function count(tab: Tab): Promise<void> {
  const button = tab.app.locator("button").first();
  await button.click();
  await tab.app.locator("body").getByText(/\b1\b/).first().waitFor();
}

const NOTHING = { cookie: "", stored: null };
const LEFT = { cookie: "left=here", stored: "here" };
/** What the app of the frame has left with the browser. */
const leftBy = (tab: Tab) => tab.app.locator("body").evaluate(() => ({ cookie: document.cookie, stored: localStorage.getItem("left") }));
const leave = (tab: Tab) => tab.app.locator("body").evaluate(async () => {
  localStorage.setItem("left", "here");
  document.cookie = "left=here; max-age=1000";
  // The server sees the cookie, so the page has it.
  await fetch(location.href);
});

function worksWith(id: string): Case {
  return async visit => {
    const tab = await visit.open(id);
    const title = await tab.heading.innerText();
    await count(tab);
    await tab.edit(title, EDITED);
    await tab.heading.getByText(EDITED).waitFor();
    if (HOT.has(id)) await tab.app.locator("body").getByText(/\b1\b/).first().waitFor();
    assert.deepEqual(tab.problems, []);
  };
}
/** Templates without a script for it. */
const SHOW_BUILD = "vite preview --host 127.0.0.1 --port 5173 --strictPort";
/** The page runs `bun run dev`, so that has to build the project and serve what came of it. */
async function serveBuild(tab: Tab, folder: string): Promise<void> {
  const path = `${folder}/package.json`;
  const manifest = JSON.parse((await tab.read(path))!) as { scripts: Record<string, string> };
  const { build, start = SHOW_BUILD } = manifest.scripts;
  assert.ok(build);
  await tab.write(path, JSON.stringify({ ...manifest, scripts: { ...manifest.scripts, dev: `${build} && ${start}` } }, null, 2));
  await tab.restart();
}
function buildsAndServes(id: string): Case {
  return async visit => {
    const tab = await visit.open(id);
    const title = await tab.heading.innerText();
    await serveBuild(tab, `${HOME}/${id}`);
    await tab.heading.getByText(title).waitFor();
    await count(tab);
    assert.deepEqual(tab.problems, []);
  };
}

/** The smallest template. */
const BASE = "vanilla";
async function put({ files }: App, visit: Visit): Promise<Tab> {
  const tab = await visit.open(BASE);
  await tab.replace(`${HOME}/${BASE}`, files());
  return tab;
}
async function use(tab: Tab, { heading, isWithoutCount, check }: App): Promise<void> {
  await tab.heading.getByText(heading).waitFor();
  if (!isWithoutCount) await count(tab);
  await check?.(tab);
}
function appWorks(app: App): Case {
  return async visit => {
    const tab = await put(app, visit);
    await tab.restart();
    await use(tab, app);
    await tab.go("/");
    await tab.open(app.edited);
    await tab.edit(app.heading, EDITED);
    await tab.heading.getByText(EDITED).waitFor();
  };
}
function appIsBuilt(app: App): Case {
  return async visit => {
    const tab = await put(app, visit);
    await serveBuild(tab, `${HOME}/${BASE}`);
    await use(tab, app);
  };
}

const eachTemplate = Object.fromEntries(templates.map(({ id }) => [`shows and updates ${id}`, worksWith(id)]));

const eachBuild = Object.fromEntries(templates.map(({ id }) => [`builds and serves ${id}`, buildsAndServes(id)]));
const eachApp = Object.fromEntries(Object.entries(apps).flatMap(([name, app]) => [[`shows and updates ${name}`, appWorks(app)], [`builds and serves ${name}`, appIsBuilt(app)]]));

const others: Readonly<Record<string, Case>> = {
  async "keeps an edit when the page loads again"(visit) {
    const tab = await visit.open();
    await tab.edit("Hello from hono", EDITED);
    await tab.heading.getByText(EDITED).waitFor();
    await tab.page.reload();
    await tab.ready();
    await tab.heading.getByText(EDITED).waitFor();
  },

  async "keeps each project while another one is open"(visit) {
    const tab = await visit.open();
    await tab.edit("Hello from hono", EDITED);
    await tab.page.locator("#template").selectOption("vanilla");
    await tab.heading.getByText("Hello from vanilla TypeScript").waitFor();
    assert.equal(new URL(tab.page.url()).searchParams.get("template"), "vanilla");
    await tab.page.locator("#template:enabled").selectOption("hono");
    await tab.heading.getByText(EDITED).waitFor();
  },

  async "keeps the cookies and storage of an app for its own project"(visit) {
    const tab = await visit.open();
    await leave(tab);
    await tab.page.reload();
    await tab.ready();
    assert.deepEqual(await leftBy(tab), LEFT);
    await tab.page.locator("#template").selectOption("vanilla");
    await tab.heading.getByText("Hello from vanilla TypeScript").waitFor();
    assert.deepEqual(await leftBy(tab), NOTHING);
    await tab.page.locator("#template:enabled").selectOption("hono");
    await tab.heading.getByText("Hello from hono").waitFor();
    assert.deepEqual(await leftBy(tab), LEFT);
    await tab.page.locator("#reset:enabled").click();
    await tab.page.locator('#server-dot[data-state="starting"]').waitFor();
    await tab.ready();
    assert.deepEqual(await leftBy(tab), NOTHING);
  },

  async "puts the template back"(visit) {
    const tab = await visit.open();
    await tab.edit("Hello from hono", EDITED);
    await tab.heading.getByText(EDITED).waitFor();
    await tab.page.locator("#reset:enabled").click();
    await tab.heading.getByText("Hello from hono").waitFor();
    assert.ok(!(await tab.read(`${HOME}/hono/src/page.html`))?.includes(EDITED));
  },

  async "starts the dev server again"(visit) {
    const tab = await visit.open();
    await tab.restart();
    await tab.heading.getByText("Hello from hono").waitFor();
  },

  async "says that the dev server has ended"(visit) {
    const tab = await visit.open();
    await tab.page.locator("#terminal textarea").focus();
    await tab.page.keyboard.press("Control+C");
    await tab.page.locator('#server-dot[data-state="down"]').waitFor();
    assert.match(await tab.status.innerText(), /press Restart/);
  },

  async "opens in the next tab when the first one closes"(visit) {
    const first = await visit.open();
    const second = await visit.tab();
    await second.status.getByText("open in another tab").waitFor();
    await first.page.close();
    await second.ready();
  },

  /** Storage is said to be nearly full, and the install fails until there is room. */
  async "makes room with the packages of another project"(visit) {
    const tab = await visit.open("vanilla");
    assert.ok(await tab.has(`${HOME}/vanilla/node_modules`));
    await tab.page.evaluate(() => {
      navigator.storage.estimate = () => Promise.resolve({ quota: 1, usage: 1 });
    });
    await tab.page.route(/registry\.npmjs\.org/, route => route.abort());
    await tab.page.locator("#template").selectOption("hono");
    await tab.page.locator('#server-dot[data-state="down"]').waitFor();
    assert.ok(!await tab.has(`${HOME}/vanilla/node_modules`));
    assert.ok(await tab.has(`${HOME}/vanilla/package.json`));
  },
};

export const cases: Readonly<Record<string, Case>> = { ...others, ...eachTemplate, ...eachBuild, ...eachApp };

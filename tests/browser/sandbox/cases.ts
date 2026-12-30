import assert from "node:assert/strict";
import { templates } from "../../../sandbox/src/template-catalog.ts";
import type { Difference } from "../differences.ts";
import type { Tab, Visit } from "./visit.ts";

type Case = (visit: Visit) => Promise<void>;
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
const eachTemplate = Object.fromEntries(templates.map(({ id }) => [`shows and updates ${id}`, worksWith(id)]));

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
    await tab.page.locator("#template").selectOption("vite-vue");
    await tab.heading.getByText("Hello from vite-vue").waitFor();
    // What opens without a choice needs no name in the address.
    assert.equal(new URL(tab.page.url()).searchParams.get("template"), null);
    await tab.page.locator("#template:enabled").selectOption("hono");
    await tab.heading.getByText(EDITED).waitFor();
    assert.equal(new URL(tab.page.url()).searchParams.get("template"), "hono");
  },

  async "keeps the cookies and storage of an app for its own project"(visit) {
    const tab = await visit.open();
    await leave(tab);
    await tab.page.reload();
    await tab.ready();
    assert.deepEqual(await leftBy(tab), LEFT);
    await tab.page.locator("#template").selectOption("vite-vue");
    await tab.heading.getByText("Hello from vite-vue").waitFor();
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
    assert.ok(!(await tab.read("/home/user/hono/src/page.html"))?.includes(EDITED));
  },

  async "starts the dev server again"(visit) {
    const tab = await visit.open();
    await tab.page.locator("#restart:enabled").click();
    await tab.page.locator('#server-dot[data-state="starting"]').waitFor();
    await tab.ready();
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
    const tab = await visit.open("vite-vue");
    assert.ok(await tab.has("/home/user/vite-vue/node_modules"));
    await tab.page.evaluate(() => {
      navigator.storage.estimate = () => Promise.resolve({ quota: 1, usage: 1 });
    });
    await tab.page.route(/registry\.npmjs\.org/, route => route.abort());
    await tab.page.locator("#template").selectOption("hono");
    await tab.page.locator('#server-dot[data-state="down"]').waitFor();
    assert.ok(!await tab.has("/home/user/vite-vue/node_modules"));
    assert.ok(await tab.has("/home/user/vite-vue/package.json"));
  },
};

export const cases: Readonly<Record<string, Case>> = { ...others, ...eachTemplate };

/** What is known to fail, and what has to change until it can come back. */
export const skips: readonly Difference[] = [
  {
    reason: "Vite 8 and Angular's build share memory with their workers. That needs the kernel's port to adapters (waffle-computer/kernel#2271) and worker_threads that share memory over it",
    cases: ["shows and updates vite-react", "shows and updates vanilla", "shows and updates angular"],
  },
  { reason: "its updates come from a second port of the server, and a preview only reaches its own", cases: ["shows and updates solidstart"] },
  { reason: "the page loses its body after a click, with Bun on Linux too, so the template needs a repair", cases: ["shows and updates qwik"] },
];

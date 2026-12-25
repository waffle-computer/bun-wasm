/** One program with six listeners: Next.js, and five servers that it passes requests on to. */
import assert from "node:assert/strict";
import type { Tab } from "./visit.ts";

const SERVERS = ["express", "koa", "fastify", "hono", "elysia"] as const;
const JSON_TYPE = { "content-type": "application/json" };
interface Items { readonly items: readonly string[]; readonly query?: string | null }

/** Uses the page of a server like a visitor. */
async function usesPage({ app }: Tab, name: string): Promise<void> {
  const note = `from ${name}`, items = app.getByTestId("server-items");
  await app.getByRole("heading", { name, exact: true }).waitFor();
  await app.getByRole("button", { name: "Client clicks: 0" }).click();
  await app.getByRole("button", { name: "Client clicks: 1" }).waitFor();
  assert.ok(!(await items.innerText()).includes(note));
  await app.getByRole("textbox", { name: "Note" }).fill(note);
  await app.getByRole("button", { name: "Add note" }).click();
  await app.getByRole("status").getByText("POST 201").waitFor();
  await items.getByText(note).waitFor();
}
async function answers(tab: Tab, name: string): Promise<void> {
  const path = `/api/${name}/items`, read = await tab.fetch(`${path}?q=two%20words`);
  assert.equal(read.status, 200);
  assert.deepEqual(JSON.parse(read.text) as Items, { items: [`from ${name}`], query: "two words" });
  assert.equal((await tab.fetch(path, { "x-deny": "1" })).status, 403);
  assert.equal((await tab.fetch(path, JSON_TYPE, "{}")).status, 400);
  assert.equal((await tab.fetch(`/api/${name}/missing`)).status, 404);
}

export async function showsFiveServers(tab: Tab): Promise<void> {
  for (const name of SERVERS) {
    await tab.go(`/framework/${name}`);
    await usesPage(tab, name);
    await answers(tab, name);
  }
  assert.match((await tab.fetch("/api/express/stream")).text, /^items:1\n/);
  assert.equal((await tab.fetch("/api/next", JSON_TYPE, '{"text":"from next"}')).status, 201);
  assert.deepEqual(JSON.parse((await tab.fetch("/api/next")).text) as Items, { items: ["from next"], query: null });
  assert.equal((await tab.fetch("/probe.txt")).text, "framework asset\n");
}

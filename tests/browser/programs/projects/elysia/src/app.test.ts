import { expect, test } from "bun:test";
import { app } from "./app";
const ask = (path: string, init?: RequestInit) => app.handle(new Request(`http://localhost${path}`, init));
test("greets", async () => expect(await (await ask("/")).text()).toBe("Hello from Elysia"));
test("refuses a short note", async () => {
  const answer = await ask("/notes", { method: "POST", headers: { "content-type": "application/json" }, body: '{"text":"x"}' });
  expect(answer.status).toBe(422);
});

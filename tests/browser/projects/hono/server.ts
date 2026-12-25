import { Hono } from "hono";

const app = new Hono();
app.use("*", async (c, next) => {
  await next();
  c.header("x-framework", "hono");
});
app.get("/", c => c.text("hello"));
app.get("/items/:id", c => {
  const id = c.req.param("id"), tag = c.req.query("tag");
  if (!/^\d+$/.test(id) || !tag) return c.json({ error: "invalid item" }, 400);
  return c.json({ id, tag });
});
Bun.serve({ hostname: "127.0.0.1", port: Number(process.env.PORT), fetch: app.fetch });

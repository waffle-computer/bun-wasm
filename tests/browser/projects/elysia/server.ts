import { Elysia, t } from "elysia";

new Elysia()
  .onRequest(({ set }) => { set.headers["x-framework"] = "elysia"; })
  .get("/", () => "hello")
  .get("/items/:id", ({ params: { id }, query: { tag } }) => ({ id, tag }), {
    params: t.Object({ id: t.String({ pattern: "^[0-9]+$" }) }),
    query: t.Object({ tag: t.String({ minLength: 1 }) }),
  })
  .listen({ hostname: "127.0.0.1", port: Number(process.env.PORT) });

import Fastify from "fastify";

const app = Fastify();
app.addHook("onRequest", async (_request, reply) => { reply.header("x-framework", "fastify"); });
app.get("/", async () => "hello");
app.get<{ Params: { id: string }; Querystring: { tag: string } }>("/items/:id", {
  schema: {
    params: { type: "object", required: ["id"], properties: { id: { type: "string", pattern: "^[0-9]+$" } } },
    querystring: { type: "object", required: ["tag"], properties: { tag: { type: "string", minLength: 1 } } },
  },
}, async ({ params: { id }, query: { tag } }) => ({ id, tag }));
await app.listen({ host: "127.0.0.1", port: Number(process.env.PORT) });

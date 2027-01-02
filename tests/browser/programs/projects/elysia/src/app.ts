import { cors } from "@elysiajs/cors";
import { openapi } from "@elysiajs/openapi";
import { Elysia, sse, t } from "elysia";

const notes = new Map<number, string>([[1, "first"]]);
export const app = new Elysia()
  .use(cors())
  .use(openapi())
  .onError(({ code, status }) => code === "NOT_FOUND" ? status(404, "nothing here") : undefined)
  .get("/", () => "Hello from Elysia")
  .group("/notes", group => group
    .get("/", () => Array.from(notes, ([id, text]) => ({ id, text })))
    .get("/:id", ({ params: { id }, status }) => notes.get(id) ?? status(404, "no such note"), { params: t.Object({ id: t.Number() }) })
    .post("/", ({ body: { text }, set }) => {
      const id = notes.size + 1;
      notes.set(id, text);
      set.status = 201;
      return { id, text };
    }, { body: t.Object({ text: t.String({ minLength: 2 }) }) }))
  .get("/visits", ({ cookie: { visits } }) => (visits!.value = Number(visits!.value ?? 0) + 1))
  .post("/upload", ({ body: { file } }) => ({ name: file.name, size: file.size }), { body: t.Object({ file: t.File() }) })
  .get("/count", async function* () {
    for (let n = 1; n <= 3; n++) yield sse({ event: "count", data: String(n) });
  })
  .ws("/echo", { body: t.Object({ say: t.String() }), message: (ws, { say }) => void ws.send({ said: say.toUpperCase() }) });

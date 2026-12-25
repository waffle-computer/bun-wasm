import Router from "@koa/router";
import Koa from "koa";

const app = new Koa(), router = new Router();
app.use(async (context, next) => {
  context.set("x-framework", "koa");
  await next();
});
router.get("/", context => { context.body = "hello"; });
router.get("/items/:id", context => {
  const { id } = context.params, { tag } = context.query;
  const isRight = /^\d+$/.test(id) && typeof tag === "string" && tag !== "";
  context.status = isRight ? 200 : 400;
  context.body = isRight ? { id, tag } : { error: "invalid item" };
});
app.use(router.routes());
app.use(router.allowedMethods());
app.listen(Number(process.env.PORT), "127.0.0.1");

import express from "express";

const app = express();
app.use((_request, response, next) => {
  response.set("x-framework", "express");
  next();
});
app.get("/", (_request, response) => response.send("hello"));
app.get("/items/:id", (request, response) => {
  const { id } = request.params, { tag } = request.query;
  if (!/^\d+$/.test(id) || typeof tag !== "string" || !tag) return response.status(400).json({ error: "invalid item" });
  return response.json({ id, tag });
});
app.listen(Number(process.env.PORT), "127.0.0.1");

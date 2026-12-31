import { word } from "./word.ts";

const page = `<!doctype html><script src="/probe.js"></script><h1>${word}</h1>`;
Bun.serve({
  port: 3000,
  routes: { "/word": () => new Response(word), "/probe.js": () => new Response(Bun.file("probe.js")) },
  fetch: () => new Response(page, { headers: { "content-type": "text/html" } }),
});

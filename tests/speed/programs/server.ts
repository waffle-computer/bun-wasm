/** Answers `hello`, and 1 MiB at `/big`. Prints its port. */
const big = new Uint8Array(1024 * 1024).fill(120);
const server = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch: ({ url }) => new Response(url.endsWith("/big") ? big : "hello"),
});
console.log(server.port);

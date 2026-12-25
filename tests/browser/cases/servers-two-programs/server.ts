const big = "0123456789".repeat(30000);
const server = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  async fetch(request) {
    const { pathname, searchParams } = new URL(request.url);
    if (pathname === "/big") return new Response(big);
    if (pathname === "/length") return new Response(String((await request.text()).length));
    if (pathname === "/slow") {
      await Bun.sleep(50);
      return Response.json({ slow: searchParams.get("q") });
    }
    if (pathname === "/off") {
      setTimeout(() => void server.stop(true), 10);
      return new Response("off");
    }
    return new Response(`hello ${request.method}`, { status: 201, headers: { "x-from": "bun" } });
  },
});
await Bun.write("port", String(server.port));
export {};

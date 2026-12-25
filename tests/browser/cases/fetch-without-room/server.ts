const server = Bun.serve({ port: 0, hostname: "127.0.0.1", idleTimeout: 0, fetch: () => new Response("answered") });
await Bun.write("port", String(server.port));

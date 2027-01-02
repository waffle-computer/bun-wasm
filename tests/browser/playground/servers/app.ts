// Two apps that each own a whole origin, with cookies, a WebSocket and links to new tabs.
const HTML = { "content-type": "text/html; charset=utf-8" };
const LOGO = `<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"/>`;
const SCRIPT = `document.querySelector("#asset").textContent = "asset arrived";
fetch("/api/name").then(answer => answer.text()).then(name => { document.querySelector("#name").textContent = name; });`;
const asked: string[] = [];

const page = (path: string): string => `<!doctype html><title>app</title><script src="/probe.js"></script>
<h1>${path}</h1><p id="asset"></p><p id="name"></p><img src="/logo.svg">
<a id="link" href="/report?from=link" target="_blank">link</a>
<button id="open" onclick="window.open('/report?from=open')">open</button>
<button id="window" onclick="window.open('/report?from=window', '', 'width=600,height=400')">window</button>
<script src="/assets/app.js"></script>`;

function serve(port: number, name: string) {
  const answers: Record<string, (request: Request) => Response> = {
    "/probe.js": () => new Response(Bun.file(`${import.meta.dir}/probe.js`)),
    "/assets/app.js": () => new Response(SCRIPT, { headers: { "content-type": "text/javascript" } }),
    "/worker.js": () => new Response(`postMessage("worker arrived")`, { headers: { "content-type": "text/javascript" } }),
    "/logo.svg": () => new Response(LOGO, { headers: { "content-type": "image/svg+xml" } }),
    "/api/name": () => new Response(name),
    "/api/request": ({ headers }) => Response.json({ cookie: headers.get("cookie") ?? "", host: headers.get("host"), origin: headers.get("origin") }),
    "/api/asked": () => Response.json(asked),
  };
  Bun.serve({
    port,
    fetch(request, server) {
      const { pathname } = new URL(request.url);
      asked.push(`${name} ${pathname}`);
      if (pathname === "/ws") return server.upgrade(request) ? undefined : new Response("no upgrade", { status: 400 });
      const answer = answers[pathname];
      if (answer) return answer(request);
      const headers = new Headers(HTML);
      if (pathname === "/") {
        headers.append("set-cookie", `sid=secret-${name}; Path=/; HttpOnly`);
        headers.append("set-cookie", `theme=dark-${name}; Path=/`);
      }
      return new Response(page(pathname), { headers });
    },
    websocket: { message(socket, message) { socket.send(`echo: ${String(message)}`); } },
  });
}
serve(3000, "one");
serve(3001, "two");

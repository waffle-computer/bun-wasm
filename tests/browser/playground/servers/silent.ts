// Pages that say nothing about themselves, or not what their address says. The first page has two policies, one of an
// app and one of a proxy before it, and only a script that meets both runs there.
const asked: string[] = [];
const html = (title: string, headers: HeadersInit = {}) => new Response(`<!doctype html><title>${title}</title><h1>${title}</h1>`, { headers: { "content-type": "text/html", ...headers } });
const moved = (location: string) => new Response(null, { status: 302, headers: { location } });
const answers: Record<string, () => Response | Promise<Response>> = {
  "/probe.js": () => new Response(Bun.file(`${import.meta.dir}/probe.js`)),
  "/plain": () => new Response("plain text"),
  "/locked": () => html("locked", { "content-security-policy": "script-src 'none'" }),
  "/sandboxed": () => html("sandboxed", { "content-security-policy": "sandbox allow-scripts" }),
  "/moved": () => moved("/plain?moved"),
  "/detour": () => moved("/never?detour"),
  "/never": () => new Promise<Response>(() => {}),
};
Bun.serve({
  port: 3000,
  fetch(request) {
    const { pathname } = new URL(request.url);
    if (pathname === "/asked") return Response.json(asked);
    asked.push(pathname);
    const answer = answers[pathname];
    if (answer) return answer();
    const headers = new Headers({ "content-type": "text/html", "set-cookie": "theme=silent; Path=/" });
    headers.append("content-security-policy", "script-src 'self' 'nonce-proxy' 'unsafe-eval'");
    headers.append("content-security-policy", "script-src 'nonce-app' 'unsafe-eval'");
    return new Response(`<!doctype html><title>policies</title><script nonce="app" src="/probe.js"></script><h1>${pathname}</h1>`, { headers });
  },
});

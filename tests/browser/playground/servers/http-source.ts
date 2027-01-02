// A page that takes scripts only from its own host, which it gives as an `http` address.
Bun.serve({
  port: 3000,
  fetch({ url, headers }) {
    if (new URL(url).pathname === "/probe.js") return new Response(Bun.file(`${import.meta.dir}/probe.js`));
    const [name, port = 80] = headers.get("host")!.split(":");
    const policy = `script-src http://${name}:${port} 'unsafe-eval'`;
    return new Response(`<!doctype html><title>source</title><script src="/probe.js"></script><p id="policy">${policy}</p>`, {
      headers: { "content-type": "text/html", "content-security-policy": policy, "set-cookie": "theme=source; Path=/" },
    });
  },
});

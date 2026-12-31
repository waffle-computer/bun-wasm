// Every way an HTTP request can end early reaches its owner, and credentials reach the server.
import http from "node:http";
import net from "node:net";
import type { AddressInfo } from "node:net";

const HEAD = "HTTP/1.1 200 OK\r\n";
const replies: Record<string, { text: string; cut?: boolean }> = {
  "/fixed": { text: `${HEAD}Content-Length: 10\r\n\r\nabc`, cut: true },
  "/chunked": { text: `${HEAD}Transfer-Encoding: chunked\r\n\r\n3\r\nabc\r\n`, cut: true },
  "/invalid": { text: `${HEAD}Transfer-Encoding: chunked\r\n\r\n3\r\nabc\r\nzz\r\n` },
  "/whole": { text: `${HEAD}Content-Length: 3\r\nConnection: close\r\n\r\nabc`, cut: true },
  "/open": { text: `${HEAD}Content-Length: 10\r\n\r\nabc` },
};
const authorization: string[] = [];
const server = net.createServer(socket => {
  socket.on("error", () => {});
  socket.on("data", data => {
    const text = data.toString("latin1");
    const path = text.split(" ")[1];
    if (path === "/auth") {
      authorization.push(/^authorization: (.*)$/im.exec(text)?.[1] ?? "none");
      socket.end(`${HEAD}Content-Length: 0\r\nConnection: close\r\n\r\n`);
      return;
    }
    const reply = replies[path];
    if (!reply) return;
    socket.write(reply.text);
    if (reply.cut) socket.end();
  });
});
await new Promise<void>(resolve => server.listen(0, "127.0.0.1", () => resolve()));
const { port } = server.address() as AddressInfo;

type Failure = Error & { code?: string; cause?: unknown };
type Options = http.RequestOptions & { onData?: (request: http.ClientRequest) => void };
function describe({ name, code, message, cause }: Failure) {
  // The parser's own words are not part of this contract.
  if (code?.startsWith("HPE_")) return code;
  return cause === undefined ? `${name} ${code} ${message}` : `${name} ${code} ${message} (${String(cause)})`;
}

// The order between a request's events and its response's differs by transport, so each keeps its own list.
function watch(path: string, { onData, ...options }: Options = {}) {
  const onRequest: string[] = [];
  const onResponse: string[] = [];
  const request = http.get({ port, path, agent: false, ...options }, response => {
    response.on("data", chunk => { onResponse.push(`data ${chunk}`); onData?.(request); });
    for (const event of ["end", "aborted", "close"]) response.on(event, () => onResponse.push(event));
    response.on("error", (error: Failure) => onResponse.push(describe(error)));
    response.on("close", () => onResponse.push(`complete ${response.complete}`));
  });
  request.on("error", (error: Failure) => onRequest.push(describe(error)));
  request.on("close", () => onRequest.push("close"));
  return { request, onRequest, onResponse };
}
const turns = () => new Promise(resolve => setTimeout(resolve, 60));
async function show(name: string, seen: ReturnType<typeof watch>, act?: () => void) {
  await turns();
  act?.();
  await turns();
  console.log(name, JSON.stringify({ request: seen.onRequest, response: seen.onResponse }));
  seen.request.destroy();
}

for (const path of ["/fixed", "/chunked", "/invalid"]) await show(`cut ${path}`, watch(path));

const pieces: string[] = [];
await new Promise<void>(resolve => {
  http.get({ port, path: "/fixed", agent: false }, async response => {
    try { for await (const chunk of response) pieces.push(String(chunk)); }
    catch (error) { pieces.push(describe(error as Failure)); }
    resolve();
  });
});
console.log("iterate", JSON.stringify(pieces));
await new Promise<void>(resolve => {
  http.get({ port, path: "/fixed", agent: false }, response => {
    response.resume();
    response.on("close", () => { console.log("no error listener", response.complete, response.aborted); resolve(); });
  });
});

const waiting = new AbortController();
await show("abort while waiting", watch("/none", { signal: waiting.signal }), () => waiting.abort("stop"));
const early = AbortSignal.abort("early");
await show("aborted before", watch("/none", { signal: early }));
const during = new AbortController();
await show("abort in the body", watch("/open", { signal: during.signal, onData: () => during.abort("stop") }));
const late = new AbortController();
const finished = watch("/whole", { signal: late.signal });
await show("abort after the end", finished, () => { late.abort("late"); finished.request.destroy(); });

const bare = watch("/none");
await show("destroy while waiting", bare, () => { bare.request.destroy(); });
const own = watch("/none");
await show("destroy with an error", own, () => { own.request.destroy(new Error("mine")); });
await show("destroy in the body", watch("/open", { onData: request => request.destroy() }));
const unsent = http.request({ port, path: "/none", agent: false });
const unsentEvents: string[] = [];
unsent.on("error", (error: Failure) => unsentEvents.push(describe(error)));
unsent.on("close", () => unsentEvents.push("close"));
unsent.destroy();
await turns();
console.log("destroy before the end", JSON.stringify(unsentEvents));

const credentials: [string, http.RequestOptions][] = [
  ["", {}],
  ["u:p%40@", {}],
  ["u:p%40@", { auth: "u:p" }],
  ["u:p%40@", { headers: { authorization: "Bearer token" } }],
];
for (const [user, options] of credentials) {
  await new Promise<void>((resolve, reject) => {
    http.get(`http://${user}127.0.0.1:${port}/auth`, { agent: false, ...options }, response => {
      response.resume();
      response.on("end", resolve);
    }).on("error", reject);
  });
}
console.log("authorization", JSON.stringify(authorization));
server.close();

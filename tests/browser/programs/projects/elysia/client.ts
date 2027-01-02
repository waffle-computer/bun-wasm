const base = "http://localhost:48301";
const json = { "content-type": "application/json" };
async function show(path: string, init?: RequestInit): Promise<void> {
  const answer = await fetch(base + path, init);
  const text = await answer.text();
  console.log(init?.method ?? "GET", path, answer.status, answer.headers.get("content-type"), text.length > 500 ? `${text.length > 0}` : text.trim());
}
await show("/");
await show("/notes", { method: "POST", headers: json, body: JSON.stringify({ text: "second" }) });
await show("/notes");
await show("/notes/2");
await show("/notes/two");
await show("/notes/9");
await show("/notes", { method: "POST", headers: json, body: JSON.stringify({ text: "x" }) });
await show("/nowhere");
await show("/count");
await show("/openapi/json");
const form = new FormData();
form.set("file", new File(["some bytes"], "some.txt"));
await show("/upload", { method: "POST", body: form });
const visit = await fetch(`${base}/visits`);
const cookie = visit.headers.getSetCookie()[0]!.split(";")[0]!;
await show("/visits", { headers: { cookie } });
await show("/notes", { method: "OPTIONS", headers: { origin: "http://example.com", "access-control-request-method": "POST" } });
const socket = new WebSocket("ws://localhost:48301/echo");
socket.onopen = () => socket.send(JSON.stringify({ say: "hello" }));
socket.onmessage = ({ data }) => { console.log("socket", data); socket.close(); };
await new Promise(resolve => (socket.onclose = resolve));
console.log("closed");

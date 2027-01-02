import { io } from "socket.io-client";
const base = "http://localhost:48302";
async function show(path, init) {
  const answer = await fetch(base + path, init);
  const text = await answer.text();
  console.log(init?.method ?? "GET", path, answer.status, answer.headers.get("content-type"), answer.headers.get("content-encoding"), text.length > 300 ? text.length : text.trim());
  return answer;
}
await show("/");
await show("/hello/<b>you</b>".replaceAll("/b", "%2Fb"));
const first = await show("/count");
await show("/count", { headers: { cookie: first.headers.getSetCookie()[0].split(";")[0] } });
await show("/echo", { method: "POST", headers: { "content-type": "application/json" }, body: '{"a":[1,2]}' });
await show("/echo", { method: "POST", headers: { "content-type": "application/json" }, body: "{wrong" });
const form = new FormData();
form.set("file", new File(["some bytes"], "some.txt"));
await show("/upload", { method: "POST", body: form });
await show("/fails");
await show("/large");
await show("/nowhere");
const [one, two] = [io(base), io(base, { transports: ["websocket"] })];
await Promise.all([one, two].map(socket => new Promise(resolve => socket.on("connect", resolve))));
if (one.io.engine.transport.name !== "websocket") await new Promise(resolve => one.io.engine.once("upgrade", resolve));
const heard = new Promise(resolve => two.on("said", resolve));
console.log("length", await one.emitWithAck("say", "hello"), "said", await heard);
console.log("bytes", (await two.emitWithAck("bytes", new Uint8Array([1, 2, 3]))).toString("hex"), one.io.engine.transport.name);
one.close();
two.close();

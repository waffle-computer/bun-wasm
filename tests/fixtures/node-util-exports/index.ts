// The parts of node:util that few programs name, and the names of every one of them.
import * as u from "node:util"; import * as sys from "node:sys";
const t = (name, f) => { try { console.log(name, f()); } catch (e) { console.log(name, "throws", e.name, e.code, e.message); } };
console.log(["aborted","MIMEType","MIMEParams","getSystemErrorName","getSystemErrorMap","getSystemErrorMessage","getCallSites","convertProcessSignalToExitCode","setTraceSigInt"].map(n => [n, typeof u[n], u[n]?.name, u[n]?.length, sys[n] === u[n]].join()).join("\n"));
for (const v of [-2, -9999, 0, 1.5, "x", -4095]) { t("name " + v, () => u.getSystemErrorName(v)); t("message " + v, () => u.getSystemErrorMessage(v)); }
t("map", () => [...u.getSystemErrorMap()].sort((a,b)=>b[0]-a[0]).map(String).join("|"));
t("map fresh", () => u.getSystemErrorMap() === u.getSystemErrorMap());
t("exit", () => [u.convertProcessSignalToExitCode("SIGTERM"), u.convertProcessSignalToExitCode("SIGKILL")]);
t("exit bad", () => u.convertProcessSignalToExitCode("NOPE"));
t("exit bad", () => u.convertProcessSignalToExitCode(9));
t("trace", () => u.setTraceSigInt(true)); t("trace", () => u.setTraceSigInt(1));
for (const s of ["text/html; charset=UTF-8; q=\"a;\\\"b\"", " Text/PLAIN ;x=1;x=2;y=;z", "text", "te xt/html", "text/", "text/ht ml", "/x", "a/b;c=\"open;d=1", "a/b; =v;n=v v ;m=\"\""]) t(JSON.stringify(s), () => { const m = new u.MIMEType(s); return [String(m), m.type, m.subtype, m.essence, JSON.stringify([...m.params]), JSON.stringify(m)].join(" | "); });
t("mime set", () => { const m = new u.MIMEType("a/b"); m.type = "Q"; m.subtype = "W"; m.params.set("k", "v w\"\\"); return [String(m), m.params.get("k"), m.params.get("nope"), m.params.has("k"), [...m.params.keys()], [...m.params.values()], (m.params.delete("k"), String(m))]; });
t("mime set bad", () => { new u.MIMEType("a/b").type = "q w"; });
t("mime set bad", () => { new u.MIMEType("a/b").params.set("a b", "c"); });
t("mime set bad", () => { new u.MIMEType("a/b").params.set("a", "\u0001"); });
t("tag", () => Object.prototype.toString.call(new u.MIMEParams()));
function here() { return u.getCallSites(2); }
t("sites", () => { const s = here(); return [s.length, Object.keys(s[0]).join(), s[0].lineNumber > 0, s[0].column === s[0].columnNumber, typeof s[0].scriptId]; });
t("sites 1", () => u.getCallSites({ sourceMap: true }).length > 0);
for (const a of [[0], [201], ["a"], [1, 2], [1, { sourceMap: 1 }], [1.5]]) t("sites " + JSON.stringify(a), () => u.getCallSites(...a).length);
const c = new AbortController(); const p = u.aborted(c.signal, {}); let done = false; p.then(v => { done = true; console.log("aborted", v); });
await 0; console.log(done); c.signal.addEventListener("abort", e => e.stopImmediatePropagation()); c.abort(); await p; console.log(done);
console.log(await u.aborted(AbortSignal.abort(), {}));
for (const a of [[1, {}], [new AbortController().signal, 1], [{}, {}], [new AbortController().signal, null]]) t("aborted bad", () => u.aborted(...a));

// What an import can name of node:process, and what the less used names do.
import * as p from "node:process";
const names = ["addListener", "assert", "debugPort", "disconnect", "openStdin", "ref", "unref", "threadCpuUsage", "_kill", "finalization", "features", "on", "reallyExit"];
for (const n of names) console.log(n, typeof p[n], n === "on" || p[n] === p.default[n]);
const { on, listenerCount } = p;
on("custom", value => console.log("custom", value));
console.log(listenerCount("custom"), p.default.emit("custom", 1));
const t = (n, f) => { try { console.log(n, f()); } catch (e) { console.log(n, "throws", e.name, e.code, e.message); } };
t("assert", () => p.assert(1)); t("assert", () => p.assert(0)); t("assert", () => p.assert(0, "msg"));
t("cpu", () => Object.keys(p.threadCpuUsage())); t("cpu", () => typeof p.threadCpuUsage(p.threadCpuUsage()).user);
t("cpu bad", () => p.threadCpuUsage(1)); t("cpu bad", () => p.threadCpuUsage({user:-1, system: 1})); t("cpu bad", () => p.threadCpuUsage({user:1}));
t("ref", () => p.ref({ ref() { console.log("ref'd"); } })); t("unref", () => p.unref({ [Symbol.for("nodejs.unref")]() { console.log("sym"); }, unref() { console.log("unref'd"); } })); t("ref", () => p.ref(null)); t("ref", ()=>p.ref({}));
t("openStdin", () => p.openStdin() === p.stdin); p.stdin.pause();
t("debugPort", () => p.debugPort); p.default.debugPort = 9230; t("debugPort", () => p.default.debugPort); t("debugPort", () => { p.default.debugPort = 70000 }); t("dp", ()=>{p.default.debugPort="x"});t("dp", ()=>{p.default.debugPort=1});t("dp", ()=>{p.default.debugPort=0; return p.default.debugPort});
t("send", () => p.send); t("eval", () => p.default._eval);
t("_kill", () => p._kill(p.pid, 0)); t("fin", () => Object.getOwnPropertyNames(p.finalization));
t("kill", ()=>p._kill(99999999,0));

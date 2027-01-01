import * as wt from "node:worker_threads";
import { fileURLToPath } from "node:url";
const { Worker, isMainThread, postMessageToThread, threadId, threadName, parentPort, workerData } = wt;
const show = e => [e.name, e.message, e.code].join(" | ");
if (!isMainThread) {
  process.on("workerMessage", (value, source) => {
    if (value === "throw") throw new Error("no");
    if (value?.port) { value.port.postMessage("by port"); value.port.close(); return; }
    parentPort.postMessage(["got", value, typeof source, threadName, wt.isInternalThread]);
  });
  if (workerData === "sibling") parentPort.on("message", async id => {
    try { await postMessageToThread(id, { from: typeof threadId }); parentPort.postMessage("sent"); } catch (e) { parentPort.postMessage(show(e)); }
  });
  else parentPort.on("message", () => process.exit(0));
} else {
  const next = w => new Promise(r => w.once("message", r));
  const a = new Worker(new URL(import.meta.url), { name: "first", workerData: "x" });
  const b = new Worker(new URL(import.meta.url), { workerData: "sibling" });
  console.log(a.threadName, b.threadName, threadName, wt.isInternalThread);
  let got = next(a);
  await postMessageToThread(a.threadId, { hello: 1 });
  console.log(await got);
  await postMessageToThread(a.threadId, "throw").catch(e => console.log(show(e)));
  await postMessageToThread(0, 1).catch(e => console.log(show(e)));
  await postMessageToThread(99, 1).catch(e => console.log(show(e)));
  await postMessageToThread(99, 1, [], -1).catch(e => console.log(show(e)));
  // What would have gone along stays with the sender: here with a number that no thread has, later with one of a thread that ended.
  const kept = new ArrayBuffer(8);
  await postMessageToThread(99, kept, [kept]).catch(e => console.log(show(e), kept.byteLength));
  const { port1, port2 } = new wt.MessageChannel();
  const byPort = new Promise(r => port1.once("message", r));
  await postMessageToThread(a.threadId, { port: port2 }, [port2]);
  console.log(await byPort);
  got = next(a); const sent = next(b); b.postMessage(a.threadId);
  console.log(await got, await sent);
  process.on("workerMessage", (v, s) => console.log("main got", v, typeof s));
  const again = next(b); b.postMessage(0); console.log(await again);
  const gone = new Promise(r => a.once("exit", r)); a.postMessage(0); console.log("exit", await gone, a.threadId, a.threadName);
  await postMessageToThread(1, kept, [kept]).catch(e => console.log(show(e), kept.byteLength));
  await b.terminate();
}

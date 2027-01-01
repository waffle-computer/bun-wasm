// All callbacks of an iteration run before the data that arrived meanwhile: timers that are due, and queued immediates.
import net from "node:net";
const busy = (ms: number) => { const until = performance.now() + ms; while (performance.now() < until); };
const seen: string[] = [];
const server = net.createServer(socket => socket.on("data", () => seen.push("data")));
await new Promise<void>(listening => server.listen(0, "127.0.0.1", listening));
const client = net.connect((server.address() as net.AddressInfo).port, "127.0.0.1");
await new Promise<void>(connected => client.once("connect", connected));
const settle = () => new Promise(resolve => setTimeout(resolve, 100));
await settle();

async function round(name: string, later: (work: () => void) => void) {
  for (let i = 1; i <= 5; i++) {
    later(() => {
      seen.push(String(i));
      if (i === 1) { client.write("x"); setImmediate(() => seen.push("next")); }
      busy(10);
    });
  }
  busy(5); // By now every timer is due.
  await settle(); await settle();
  console.log(name, seen.splice(0).join(" "));
}
await round("immediates", work => setImmediate(work));
await round("immediates", work => setImmediate(work));
await round("timers", work => setTimeout(work, 1));

// The microtasks of the last callback run before the data that arrived meanwhile.
async function lastJob(name: string, later: (work: () => void) => void) {
  for (const i of [1, 2]) {
    later(() => {
      seen.push(String(i));
      queueMicrotask(() => seen.push(`job${i}`));
      process.nextTick(() => seen.push(`tick${i}`));
      if (i === 2) { client.write("x"); setImmediate(() => seen.push("next")); busy(10); }
    });
  }
  busy(5);
  await settle(); await settle();
  console.log(name, seen.splice(0).join(" "));
}
await lastJob("immediates with jobs", work => setImmediate(work));
await lastJob("timers with jobs", work => setTimeout(work, 1));
client.end(); server.close();

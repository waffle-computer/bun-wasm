const { setTimeout: delay }: typeof import("timers/promises") = require("timers/promises");

const order: string[] = [];
const log = (s: string) => order.push(s);

setImmediate(() => log("immediate"));
process.nextTick(() => log("nextTick"));
Promise.resolve().then(() => log("promise"));
queueMicrotask(() => log("microtask"));
log("sync");

// Register in deadline order so a pause during setup cannot reverse two deadlines.
const t = setTimeout(() => log("timeout 0"), 0);
console.log("timer object:", typeof t.ref, typeof t.unref, typeof t.hasRef, t.hasRef());
setTimeout((a, b) => log(`args ${a} ${b}`), 1, "x", "y");
const cancelled = setTimeout(() => log("cancelled!"), 5);
clearTimeout(cancelled);
setTimeout(() => log("timeout 60"), 60);
const ac = new AbortController();
ac.signal.addEventListener("abort", () => log(`abort: ${ac.signal.reason}`));
setTimeout(() => ac.abort("stop"), 90);
const promised = delay(120, "promised").then(v => log(`timers/promises: ${v}`));
setTimeout(() => log("timeout 150"), 150);
const slept = Bun.sleep(180).then(() => log("Bun.sleep resolved"));

// Each tick gets a new deadline. It can fall on either side of any one-shot timer.
const ticks: string[] = [];
const ticked = new Promise<void>(resolve => {
  const iv = setInterval(() => {
    ticks.push(`interval ${ticks.length + 1}`);
    if (ticks.length < 3) return;
    clearInterval(iv);
    resolve();
  }, 3);
});

Promise.all([promised, slept, ticked]).then(() => {
  console.log(order.concat(ticks).join("\n"));
  setTimeout(() => console.log("unref'd timer kept the process alive"), 10_000).unref();
});

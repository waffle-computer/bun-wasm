// Event loop ordering: sync, nextTick/microtasks, timers by deadline, intervals, async/await.
const log: string[] = [];
setTimeout(() => log.push("timeout 20"), 20);
setTimeout(() => log.push("timeout 0"), 0);
const t = setTimeout(() => log.push("cancelled"), 5);
clearTimeout(t);
queueMicrotask(() => log.push("microtask"));
Promise.resolve().then(() => log.push("promise"));
process.nextTick(() => log.push("nextTick"));
log.push("sync");

// Each tick counts from the one before, so on a busy computer any of them can move behind the timers above.
const intervals: string[] = [];
const ticked = new Promise<void>(resolve => {
  const iv = setInterval(() => {
    intervals.push(`interval ${intervals.length + 1}`);
    if (intervals.length < 3) return;
    clearInterval(iv);
    resolve();
  }, 7);
});

async function worker(name: string, ms: number) {
  await Bun.sleep(ms);
  log.push(`worker ${name}`);
  return name.toUpperCase();
}

(async () => {
  const results = await Promise.all([worker("b", 30), worker("a", 10)]);
  log.push(`all ${results.join(",")}`);
  const raced = await Promise.race([new Promise((r) => setTimeout(() => r("slow"), 50)), new Promise((r) => setTimeout(() => r("fast"), 1))]);
  log.push(`race ${raced}`);
  await ticked;
  // Time for a fourth tick, which must not come.
  setTimeout(() => console.log(log.concat(intervals).join("\n")), 60);
})();

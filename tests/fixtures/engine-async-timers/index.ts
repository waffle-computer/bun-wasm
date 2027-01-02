// Event loop ordering: sync, nextTick/microtasks, timers by deadline, intervals, async/await.
const log: string[] = [];
setTimeout(() => log.push("timeout 0"), 0);
const t = setTimeout(() => log.push("cancelled"), 5);
clearTimeout(t);
queueMicrotask(() => log.push("microtask"));
Promise.resolve().then(() => log.push("promise"));
process.nextTick(() => log.push("nextTick"));
log.push("sync");

// Each tick counts from the one before, so it can fall on either side of a one-shot timer.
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
  // Arm timers in deadline order even though the promises go into each array in the opposite order.
  const a = worker("a", 10);
  setTimeout(() => log.push("timeout 20"), 20);
  const b = worker("b", 30);
  const results = await Promise.all([b, a]);
  log.push(`all ${results.join(",")}`);
  const fast = new Promise(resolve => setTimeout(() => resolve("fast"), 1));
  const slow = new Promise(resolve => setTimeout(() => resolve("slow"), 50));
  const raced = await Promise.race([slow, fast]);
  log.push(`race ${raced}`);
  await ticked;
  // Time for a fourth tick, which must not come.
  setTimeout(() => console.log(log.concat(intervals).join("\n")), 60);
})();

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

// An interval counts from when it last ran, so on a busy computer it may fall behind the timeouts.
const intervals: string[] = [];
let ticks = 0;
const iv = setInterval(() => {
  ticks++;
  intervals.push(`interval ${ticks}`);
  if (ticks === 3) clearInterval(iv);
}, 7);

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
  while (ticks < 3) await Bun.sleep(5);
  await Bun.sleep(30);
  console.log(log.concat(intervals).join("\n"));
})();

/** Starts the server beside it and prints how long its answers take, in milliseconds. */
const child = Bun.spawn(["bun", "/tmp/server.ts"], { stdout: "pipe" });
const { value } = await child.stdout.getReader().read();
const url = `http://127.0.0.1:${Number(new TextDecoder().decode(value))}`;

async function answers(count: number, path: string): Promise<number[]> {
  const times: number[] = [];
  for (let i = 0; i < count; i++) {
    const start = performance.now();
    await (await fetch(url + path)).arrayBuffer();
    times.push(performance.now() - start);
  }
  return times.sort((a, b) => a - b);
}
const at = (times: readonly number[], share: number): number => times[Math.floor(times.length * share)]!;

await answers(30, "/small");
const small = await answers(300, "/small"), large = await answers(20, "/big");
const start = performance.now();
for (let i = 0; i < 20; i++) await Promise.all(Array.from({ length: 10 }, async () => (await fetch(`${url}/small`)).text()));
const together = (performance.now() - start) / 200;
child.kill();
await child.exited;
console.log(JSON.stringify({ "a small answer": at(small, 0.5), "a small answer, 95 %": at(small, 0.95), "1 MiB": at(large, 0.5), "a small answer, ten at once": together }));

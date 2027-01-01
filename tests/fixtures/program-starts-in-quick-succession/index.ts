// Programs that come to their end give back at once what they had. In Chromium a page has room for about 120 at a time.
const STARTS = 400;
const AT_ONCE = 4;

const endings = new Map<string, number>();
let started = 0;
async function startMany(): Promise<void> {
  while (started < STARTS) {
    started++;
    const child = Bun.spawn([process.execPath, "-e", "console.log('here')"], { stdout: "pipe", stderr: "pipe" });
    const [status, said, complaint] = await Promise.all([child.exited, child.stdout.text(), child.stderr.text()]);
    const ending = `${status} ${said.trim()} ${complaint.trim()}`.trim();
    endings.set(ending, (endings.get(ending) ?? 0) + 1);
  }
}
await Promise.all(Array.from({ length: AT_ONCE }, startMany));
for (const [ending, times] of endings) console.log(`${times} times: ${ending}`);

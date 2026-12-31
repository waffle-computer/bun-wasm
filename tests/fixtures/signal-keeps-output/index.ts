// What a program has printed stays when a signal ends it, from itself or from outside, at rest or at work.
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const WORK_MS = 20_000;
/** Never comes back to the event loop. The signal ends it long before. */
function work(): void {
  const start = Date.now();
  while (Date.now() - start < WORK_MS);
}
function signalFromOutside(signal: string): void {
  spawn(process.execPath, ["-e", `await Bun.sleep(300); process.kill(${process.pid}, "${signal}")`], { stdio: "ignore" });
}
const ways: Record<string, () => void> = {
  "its own signal"() { console.log("bye"); process.kill(process.pid, "SIGTERM"); work(); },
  "its own signal, again, from the handler of the first"() {
    process.once("SIGTERM", async () => { console.log("bye"); process.kill(process.pid, "SIGTERM"); });
    setInterval(() => {}, 1000);
    process.kill(process.pid, "SIGTERM");
  },
  "a signal that nobody can handle"() { console.log("bye"); process.kill(process.pid, "SIGKILL"); work(); },
  "a signal for its group"() { console.log("bye"); process.kill(0, "SIGUSR1"); work(); },
  "many lines and its own signal"() { for (let line = 0; line < 5000; line++) console.log(line); process.kill(process.pid, "SIGINT"); work(); },
  abort() { console.log("bye"); process.abort(); },
  reallyExit() { console.log("bye"); process.reallyExit(4); },
  "from outside, at work"() { signalFromOutside("SIGTERM"); console.log("one"); console.log("two"); work(); },
  "from outside, at work in a timer"() { console.log("one"); setTimeout(() => { signalFromOutside("SIGKILL"); console.log("two"); work(); }, 20); },
  "from outside, asleep"() { signalFromOutside("SIGTERM"); console.log("one"); console.log("two"); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, WORK_MS); },
};

const [, , chosen] = process.argv;
if (chosen) ways[chosen]!();
else for (const way of Object.keys(ways)) {
  // A group of its own, so that a signal for it doesn't end this program too.
  const { stdout, status, signal } = spawnSync(process.execPath, [fileURLToPath(import.meta.url), way], { encoding: "utf8", detached: true } as object) as { stdout: string; status: number | null; signal: string | null };
  const lines = stdout.trimEnd().split("\n");
  console.log(`${way}: ${status} ${signal}, ${lines.length} lines, last ${lines.slice(-2).join()}`);
}

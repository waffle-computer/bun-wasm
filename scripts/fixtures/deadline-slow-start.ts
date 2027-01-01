import { existsSync } from "node:fs";
import { join } from "node:path";

// Imported before the fixture: the process named by DEADLINE_SLOW starts its work only after the first deadline of a scenario.
const SLOWER_THAN_FIRST_DEADLINE_MS = 2000;
const [, , mode, scratch] = process.argv;

/** SIGTERM can arrive before the launcher's own script has run. It stays until its worker is up, which nobody signals. */
function exitOnceWorkerIsUp(directory: string): void {
  setInterval(() => { if (existsSync(join(directory, "worker-ready"))) process.exit(0); }, 10);
}

if (mode && scratch && mode === process.env.DEADLINE_SLOW) {
  if (mode === "launcher") process.on("SIGTERM", () => exitOnceWorkerIsUp(scratch));
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, SLOWER_THAN_FIRST_DEADLINE_MS);
}

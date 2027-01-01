// Imported before the fixture: the process named by DEADLINE_SLOW starts its work only after the first deadline of a scenario.
const SLOWER_THAN_FIRST_DEADLINE_MS = 2000;
const [, , mode] = process.argv;

if (mode && mode === process.env.DEADLINE_SLOW) {
  // A launcher handles SIGTERM once its script has run, so it still starts the worker, which nobody signals.
  if (mode === "launcher") process.on("SIGTERM", () => process.exit(0));
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, SLOWER_THAN_FIRST_DEADLINE_MS);
}

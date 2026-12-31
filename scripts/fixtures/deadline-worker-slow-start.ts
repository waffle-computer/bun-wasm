// Imported before the fixture: its worker starts only after the first deadline of a scenario.
const SLOWER_THAN_FIRST_DEADLINE_MS = 2000;

if (process.argv[2] === "worker") Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, SLOWER_THAN_FIRST_DEADLINE_MS);

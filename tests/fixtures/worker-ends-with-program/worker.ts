import { appendFileSync } from "node:fs";
import { Worker, workerData } from "node:worker_threads";

const { file, kind } = workerData as { file: string; kind: string };
const beat = () => appendFileSync(file, "x");
const kinds: Record<string, () => void> = {
  timer() { setInterval(beat, 50); },
  busy() {
    for (let next = 0;;) {
      if (Date.now() < next) continue;
      beat();
      next = Date.now() + 50;
    }
  },
  waiting() {
    beat();
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
  },
  nested() {
    new Worker(new URL(import.meta.url), { argv: process.argv.slice(2), workerData: { file, kind: "timer" } });
  },
};
kinds[kind]!();

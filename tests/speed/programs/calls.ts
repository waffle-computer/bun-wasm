/** Prints what single calls of the system cost, in microseconds each. */
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";

const folder = "/tmp/calls";
mkdirSync(folder, { recursive: true });
writeFileSync(`${folder}/small`, "hello");

const each = (count: number, work: (i: number) => void): number => {
  const start = performance.now();
  for (let i = 0; i < count; i++) work(i);
  return (performance.now() - start) * 1000 / count;
};
const resolveNothing = (i: number): void => {
  try {
    Bun.resolveSync(`./missing-${i}/`, folder);
  } catch {
    // What is measured is how long that takes.
  }
};
each(200, resolveNothing);
console.log(JSON.stringify({
  "stat": each(3000, () => void statSync(`${folder}/small`)),
  "stat of nothing": each(3000, i => void existsSync(`${folder}/none${i}`)),
  "read a small file": each(1000, () => void readFileSync(`${folder}/small`)),
  "write a small file": each(500, i => writeFileSync(`${folder}/file${i}`, "hello")),
  "resolve what is missing": each(2000, resolveNothing),
}));

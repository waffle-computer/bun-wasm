// Prints far more than a pipe holds to a descriptor that takes nothing any more, and says elsewhere how it went.
import { existsSync, writeFileSync } from "node:fs";

const [, , kind, waitsFor] = process.argv;
while (waitsFor && !existsSync(waitsFor)) Bun.sleepSync(10);
let codes = new Set<unknown>();
function attempt(act: () => unknown): void {
  try { act(); } catch (error) { codes.add((error as { code?: string }).code); }
}
function outcome(): string {
  const text = Array.from(codes).join() || "no error";
  codes = new Set();
  return text;
}
const isError = kind === "stderr";
const each = isError
  ? [console.error, console.warn, console.trace, (text: string) => console.assert(false, text)]
  : [console.log, console.info, console.debug, console.dir, console.table, console.count];
const print = isError ? console.error : console.log;
for (const method of each) attempt(() => method("short"));
for (let line = 0; line < 20_000; line++) attempt(() => print("line", line));
for (let line = 0; line < 40; line++) attempt(() => print("x".repeat(64 * 1024)));
attempt(() => print("x".repeat(1024 * 1024)));
let report = `console: ${outcome()}`;
if (!isError) {
  attempt(() => console.write("w"));
  report += `, console.write: ${outcome()}`;
}
writeFileSync("marker", report);

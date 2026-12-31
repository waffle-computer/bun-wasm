/**
 * The same session with this Bun on Linux, to see what is Pi's own: `bun tests/browser/pi/native.ts [FOLDER]`.
 * It writes what the terminal shows after each step to FOLDER.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { onLinux } from "../native-desk.ts";
import { usePi } from "./session.ts";

const { positionals: [folder] } = parseArgs({ allowPositionals: true });
if (folder) await mkdir(folder, { recursive: true });
const steps: Promise<void>[] = [];
const start = performance.now();
await onLinux("pi", async desk => {
  await usePi(desk, step => {
    console.log(`${step} (${Math.round(performance.now() - start)} ms)`);
    if (folder) steps.push(writeFile(join(folder, `${steps.length + 1}-${step.replaceAll(/\W+/g, "-")}.txt`), `${desk.text()}\n`));
  });
  console.log("PASS");
}).finally(() => Promise.all(steps));

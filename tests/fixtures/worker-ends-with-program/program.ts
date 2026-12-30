import { writeFileSync } from "node:fs";
import { Worker } from "node:worker_threads";

const [, , way, word, ...files] = process.argv;
const at = (name: string) => new URL(name, import.meta.url).pathname;
for (const file of files) {
  const kind = /-(\w+)\.log$/.exec(file)![1];
  if (kind === "child") Bun.spawn([process.execPath, at("./child.ts"), word!, file], { stdout: "ignore", stderr: "ignore" }).unref();
  else new Worker(at("./worker.ts"), { argv: [word], workerData: { file, kind } }).unref();
  writeFileSync(`${file}.made`, "x");
}
// Until all of them have begun, this may take as long as they do.
if (way === "SIGKILL while it is busy") for (;;);
await Bun.stdin.text();
if (way === "an error") throw new Error("This ends the program");
if (way === "process.exit") process.exit(3);

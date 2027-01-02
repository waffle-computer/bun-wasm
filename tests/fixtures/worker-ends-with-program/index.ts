// A worker ends with its program, however that ends and whatever the worker is doing. An ordinary child goes on.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";

const at = (name: string) => new URL(name, import.meta.url).pathname;
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
/** The limits only catch a hang. */
async function until(isSo: () => boolean, limit = 30_000) {
  for (const end = Date.now() + limit; Date.now() < end; await pause(20)) if (isSo()) return true;
  return isSo();
}
function commandLine(pid: string) {
  try { return readFileSync(`/proc/${pid}/cmdline`, "utf8"); }
  catch { return ""; }
}
/** A worker can be a process, and then its command line has the word that the program got. */
const isRunning = (word: string) => readdirSync("/proc").some(name => /^\d+$/.test(name) && commandLine(name).includes(word));
function lengthOf(file: string) {
  try { return readFileSync(file, "utf8").length; }
  catch { return 0; }
}

const KINDS = ["timer", "busy", "waiting", "nested"];
let count = 0;
function start(way: string, kinds: readonly string[]) {
  const word = `ends-${process.pid}-${count++}`, files = kinds.map(kind => at(`./${word}-${kind}.log`));
  const program = Bun.spawn([process.execPath, at("./program.ts"), way, word, ...files], { stdin: "pipe", stdout: "inherit", stderr: "ignore" });
  return { program, word, files };
}

for (const way of ["SIGKILL", "SIGKILL while it is busy", "SIGTERM", "an error", "process.exit", "its last line"]) {
  const { program, word, files } = start(way, KINDS);
  const haveBegun = await until(() => files.every(file => lengthOf(file) > 0));
  if (way.startsWith("SIG")) program.kill(way.split(" ")[0] as NodeJS.Signals);
  else program.stdin.write("end\n");
  void program.stdin.end();
  await program.exited;
  const haveEnded = await until(() => !isRunning(word), 10_000);
  const lengths = files.map(lengthOf);
  await pause(300);
  const goOn = KINDS.filter((_, index) => lengthOf(files[index]!) !== lengths[index]);
  console.log(`${way}: workers had begun: ${haveBegun}, all have ended: ${haveEnded}, ${goOn.length ? `still write: ${goOn.join()}` : "none writes"}`);
}

// These have just been made, and nothing of them runs yet.
const early = Array.from({ length: 4 }, () => start("SIGKILL at once", KINDS.slice(0, 2)));
await Promise.all(early.map(async ({ program, word, files }) => {
  await until(() => files.some(file => lengthOf(`${file}.made`) > 0));
  program.kill("SIGKILL");
  await program.exited;
}));
await pause(500);
console.log(`SIGKILL at once: all have ended: ${await until(() => !early.some(({ word }) => isRunning(word)), 10_000)}`);

const { program, word, files: [file] } = start("SIGKILL", ["child"]);
await until(() => lengthOf(file!) > 0);
program.kill("SIGKILL");
await program.exited;
const length = lengthOf(file!);
console.log(`an ordinary child goes on: ${await until(() => lengthOf(file!) > length + 5)}`);
writeFileSync(`${file}.stop`, "");
console.log(`until it ends by itself: ${await until(() => !isRunning(word))}`);
process.exit(0);

/** Starts a program that turns the raw mode on. The first argument says how it goes, the second what comes after it. */
import { spawn, spawnSync } from "node:child_process";

const raw = [`${import.meta.dir}/stays.ts`];
const ways: Readonly<Record<string, () => void>> = {
  "with SIGTERM": () => end("SIGTERM"),
  "with SIGINT": () => end("SIGINT"),
  "with SIGKILL": () => end("SIGKILL"),
  "after a time": () => {
    const { signal } = spawnSync(process.execPath, raw, { stdio: "inherit", timeout: 1500 });
    console.log(`ended ${signal}`);
  },
};
const later: Readonly<Record<string, () => void>> = {
  ends: () => process.exit(0),
  asks: () => {
    console.log(`got ${JSON.stringify(prompt("again?"))}`);
    process.exit(0);
  },
  // As a tool that waits for the next change of a file.
  waits: () => {
    console.log("waiting");
    setInterval(() => {}, 1000);
  },
};
function end(how: NodeJS.Signals): void {
  const child = spawn(process.execPath, raw, { stdio: ["inherit", "pipe", "inherit"] });
  child.stdout.once("data", () => child.kill(how));
  child.on("exit", (_, signal) => {
    console.log(`ended ${signal}`);
    later[process.argv[3] ?? "ends"]!();
  });
}
ways[process.argv[2]!]!();

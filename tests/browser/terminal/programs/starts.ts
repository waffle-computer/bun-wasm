/** Starts a program that turns the raw mode on, and ends well after that one is gone. The first argument says how it goes. */
import { spawn, spawnSync } from "node:child_process";

const raw = [`${import.meta.dir}/stays.ts`];
const ways: Readonly<Record<string, () => void>> = {
  "with SIGTERM": () => end("SIGTERM"),
  "with SIGKILL": () => end("SIGKILL"),
  "after a time": () => {
    const { signal } = spawnSync(process.execPath, raw, { stdio: "inherit", timeout: 1500 });
    console.log(`ended ${signal}`);
  },
};
function end(how: NodeJS.Signals): void {
  const child = spawn(process.execPath, raw, { stdio: ["inherit", "pipe", "inherit"] });
  child.stdout.once("data", () => child.kill(how));
  child.on("exit", (_, signal) => {
    console.log(`ended ${signal}`);
    process.exit(0);
  });
}
ways[process.argv[2]!]!();

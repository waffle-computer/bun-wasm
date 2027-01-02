/** Writes for `pages.ts`, and ends a child that has the terminal and leaves it alone, while that one has the raw mode on. */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";

const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "inherit" });
const clock = setInterval(() => {
  if (!existsSync("page-is-raw")) return;
  clearInterval(clock);
  child.kill("SIGTERM");
}, 20);
child.on("exit", (_, signal) => {
  console.log(`child ended ${signal}`);
  process.exit(0);
});

/** With a duration, share raw mode with the other end of the pipeline. Alone, wait for a signal. */
import { existsSync, openSync, unlinkSync, writeFileSync } from "node:fs";
import tty from "node:tty";

const input = process.stdin.isTTY ? process.stdin : new tty.ReadStream(openSync("/dev/tty", "r"));
const duration = process.argv[2];
if (duration) {
  // Both sides must save the original settings before either changes them.
  const left = "left-ready", right = "right-ready";
  const mine = process.stdin.isTTY ? left : right;
  const peer = process.stdin.isTTY ? right : left;
  writeFileSync(mine, "");
  while (!existsSync(peer)) await Bun.sleep(10);
  input.setRawMode(true);
  // Start counting only once both sides have raw mode on.
  unlinkSync(peer);
  while (existsSync(mine)) await Bun.sleep(10);
} else {
  input.setRawMode(true);
}
console.log("raw");
const FOR_EVER = 1_000_000;
setTimeout(() => process.exit(0), Number(duration ?? FOR_EVER));

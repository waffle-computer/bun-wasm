/** Turns the raw mode on and ends in the way that the first argument says, without turning it off. */
import { openSync } from "node:fs";
import { createInterface } from "node:readline";
import tty from "node:tty";

const { stdin, stdout } = process;
const ways: Readonly<Record<string, () => void>> = {
  "by itself": () => stdin.unref(),
  "with exit": () => process.exit(3),
  "with an error": () => {
    throw new Error("not caught");
  },
  "after destroy": () => {
    stdin.destroy();
    process.exit();
  },
  "on another descriptor": () => {
    stdin.setRawMode(false);
    const input = new tty.ReadStream(openSync("/dev/tty", "r"));
    input.setRawMode(true);
    input.destroy();
    process.exit();
  },
};
createInterface({ input: stdin, output: stdout });
console.log(process.argv[2], stdin.isRaw);
ways[process.argv[2]!]!();

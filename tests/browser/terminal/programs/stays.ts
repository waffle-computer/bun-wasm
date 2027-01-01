/** Has the raw mode on for as many milliseconds as the first argument says, or until somebody ends it. */
import { openSync } from "node:fs";
import tty from "node:tty";

const input = process.stdin.isTTY ? process.stdin : new tty.ReadStream(openSync("/dev/tty", "r"));
input.setRawMode(true);
console.log("raw");
const FOR_EVER = 1_000_000;
setTimeout(() => process.exit(0), Number(process.argv[2] ?? FOR_EVER));

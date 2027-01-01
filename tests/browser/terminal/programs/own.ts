/** Takes its data from a pipe and asks at the terminal, which it opens itself. */
import { openSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import tty from "node:tty";

const input = new tty.ReadStream(openSync("/dev/tty", "r"));
const output = new tty.WriteStream(openSync("/dev/tty", "w"));
console.log(process.stdin instanceof tty.ReadStream, input.isTTY, output.isTTY, output.columns, (await Bun.stdin.text()).trim());
const rl = createInterface({ input, output });
let ticks = 0;
const clock = setInterval(() => { if (++ticks === 3) output.write("tick\n"); }, 20);
console.log(await rl.question("Here? "));
clearInterval(clock);
rl.close();
// Bun on Linux still waits for the terminal, whatever closes.
process.exit();

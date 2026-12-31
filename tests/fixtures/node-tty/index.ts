import { closeSync, openSync } from "node:fs";
import * as fs from "node:fs";
import tty from "node:tty";

console.log(Object.keys(tty).toSorted().join(), tty.ReadStream.name, tty.WriteStream.name);
console.log([-1, 0, 1, 57, 4096].map(fd => tty.isatty(fd)).join());

const fd = openSync("/dev/null", "r+");
const input = new tty.ReadStream(fd);
console.log(input instanceof fs.ReadStream, input.isTTY, input.isRaw, input.ref() === input, input.unref() === input);
input.on("error", error => console.log(error.message));
console.log(input.setRawMode(true) === input, input.isRaw);

const output = new tty.WriteStream(fd);
console.log(output instanceof fs.WriteStream, output.isTTY, output.columns, output.getWindowSize());
for (const [name, env] of Object.entries({
  dumb: { TERM: "dumb" }, plain: { TERM: "xterm" }, many: { TERM: "xterm-256color" }, all: { COLORTERM: "truecolor" }, none: { NO_COLOR: "1", TERM: "xterm-256color" },
})) console.log(name, output.getColorDepth(env), output.hasColors(256, env));
closeSync(fd);

const source = new tty.ReadStream(openSync(import.meta.filename, "r"));
let length = 0;
for await (const piece of source) length += piece.length;
console.log("a file", length === fs.statSync(import.meta.filename).size, source.destroyed);

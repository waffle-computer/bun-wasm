/** What the two writers of a terminal say about it. */
import tty from "node:tty";
const ENVIRONMENTS = { all: { COLORTERM: "truecolor" }, many: { TERM: "xterm-256color" }, few: { TERM: "xterm" }, dumb: { TERM: "dumb" } };
for (const writer of [process.stdout, process.stderr]) {
  console.log(writer.fd, writer instanceof tty.WriteStream, writer.isTTY, writer.getWindowSize().join());
  for (const [name, env] of Object.entries(ENVIRONMENTS)) console.log(name, writer.getColorDepth(env), writer.hasColors(env), writer.hasColors(256, env));
}
console.log(process.stdin instanceof tty.ReadStream, tty.isatty(0), tty.isatty(99999), tty.isatty(-1));
process.stdout.write("cursor: here");
process.stdout.cursorTo(8);
process.stdout.clearLine(1);
process.stdout.write("moved\n");

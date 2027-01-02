// process.stdout and process.stderr are streams of node:tty also in a pipe, but know what a terminal can do only once somebody has loaded that.
const METHODS = ["cursorTo", "clearLine", "clearScreenDown", "moveCursor", "getColorDepth", "hasColors", "getWindowSize"] as const;
const writers = [process.stdout, process.stderr];
for (const writer of writers) console.log(writer.fd, writer.isTTY, METHODS.filter(name => name in writer).length);
const { WriteStream } = await import("node:tty");
const ENVIRONMENTS = { all: { COLORTERM: "truecolor" }, many: { TERM: "xterm-256color" }, dumb: { TERM: "dumb" }, none: { NO_COLOR: "1", COLORTERM: "truecolor" } };
for (const writer of writers) {
  console.log(writer instanceof WriteStream, writer.constructor.name, writer.isTTY, writer.columns, METHODS.filter(name => name in writer).length);
  for (const [name, env] of Object.entries(ENVIRONMENTS)) console.log(name, writer.getColorDepth(env), writer.hasColors(env), writer.hasColors(256, env));
}
// They stay open, whatever closes them.
process.stdout.once("close", () => process.stdout.write("still open\n"));
process.stdout.destroy();
console.log(process.stdout.destroyed, process.stdout.writable);

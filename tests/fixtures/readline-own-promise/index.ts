// The builtin modules take the methods of Promise from the engine, whatever a program puts in their place.
const { resolve } = Promise;
Promise.resolve = undefined as never;
const { createInterface } = require("node:readline") as typeof import("node:readline");
const { PassThrough } = require("node:stream") as typeof import("node:stream");
Promise.resolve = resolve;
console.log(typeof createInterface);

const rl = createInterface({ input: new PassThrough(), output: new PassThrough(), terminal: true, completer: (line: string) => [["blue"], line] });
let calls = 0;
Promise.resolve = function (this: PromiseConstructor, ...given: unknown[]) {
  calls++;
  return Reflect.apply(resolve, this, given);
} as never;
rl.write("b");
rl.write(null, { name: "tab" });
Promise.resolve = resolve;
await Bun.sleep(10);
console.log(calls, rl.line);
rl.close();

// Takes the beginning of a long input in the way that the first argument says, and has nothing more to do.
import { createInterface } from "node:readline";

const { stdin } = process;
const way = process.argv[2]!;
const stream = () => Bun.stdin.stream();
const ways: Readonly<Record<string, () => unknown>> = {
  reader: () => stream().getReader().read(),
  "two reads": async () => {
    const reader = stream().getReader();
    await reader.read();
    await reader.read();
  },
  "loop over a stream": async () => { for await (const _ of stream()) break; },
  "loop over console": async () => { for await (const _ of console) break; },
  "no read": () => stream().getReader(),
  readable: () => stdin.on("readable", () => {}),
  header: () => stdin.once("readable", () => stdin.read(4)),
  ref: () => stdin.ref?.(),
  pause: () => stdin.once("data", () => stdin.pause()),
  loop: async () => { for await (const _ of stdin) break; },
  interface: () => {
    const lines = createInterface({ input: stdin });
    lines.once("line", () => lines.close());
  },
};
const NEVER_ENDS = 77;
const LIMIT_MS = 10_000;
setTimeout(() => process.exit(NEVER_ENDS), LIMIT_MS).unref();
const noun = process.argv[3];
process.on("exit", status => console.log(`${way} of a ${noun}: ${status}`));
await ways[way]!();

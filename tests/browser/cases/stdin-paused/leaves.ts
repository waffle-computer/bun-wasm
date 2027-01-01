// Lets the input go and pauses it. What comes then is for the child, and not for the reader that is gone.
import { letGo } from "./turns.ts";

const { stdin } = process;
const stream = () => Bun.stdin.stream();
const settle = () => Bun.sleep(50);
/** A reader whose read still waits when it goes. */
async function comeAndGo(): Promise<void> {
  const reader = stream().getReader();
  const waits = reader.read().catch((error: Error) => error.name);
  await settle();
  reader.releaseLock();
  await waits;
}
const ways: Readonly<Record<string, () => Promise<void>>> = {
  loop: async () => {
    for await (const line of console) {
      console.log(`took ${line}`);
      break;
    }
    stdin.pause();
  },
  reader: async () => {
    await comeAndGo();
    stdin.pause();
  },
  late: async () => {
    stdin.resume();
    await settle();
    stdin.pause();
    await settle();
    await comeAndGo();
  },
};
const way = process.argv[2]!;
await ways[way]!();
await letGo(way);
const child = Bun.spawn([process.execPath, "-e", 'console.log("child has", JSON.stringify(await Bun.stdin.text()))'], { stdio: ["inherit", "inherit", "inherit"] });
await child.exited;
process.exit(0);

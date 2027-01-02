import { once } from "node:events";
import { Worker as Thread } from "node:worker_threads";

const program = new URL("./child.ts", import.meta.url);
console.log("web worker");
const web = new Worker(program);
await new Promise<void>((resolve, reject) => {
  web.addEventListener("error", reject);
  web.addEventListener("close", () => resolve());
});

console.log("node worker");
const [exit] = await once(new Thread(program), "exit");
console.log("exit", exit);

console.log("main");
await import("./child.ts");

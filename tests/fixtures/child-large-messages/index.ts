// Messages between a program and its child by `fork`, larger than the 64 MiB that ours had as a limit once.
import { fork, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";

const child: ChildProcess = fork(fileURLToPath(new URL("./child.ts", import.meta.url)));
const order: string[] = [];
child.on("exit", (code, signal) => order.push(`exit ${code} ${signal}`));

async function ask(message: object) {
  const answer = once(child, "message");
  child.send(message, error => order.push(error ? error.message : "sent"));
  return (await answer)[0] as { text?: string; length?: number; isWhole?: boolean };
}

// 69 Mi characters, and twice as many bytes.
const times = 23 * 2 ** 20;
const down = await ask({ text: "é😀".repeat(times) });
console.log("138 MiB to the child:", JSON.stringify(down));
const up = await ask({ wanted: times });
console.log("138 MiB from the child: whole", up.text === "é😀".repeat(times));
console.log("the next message:", JSON.stringify(await ask({ text: "é😀" })));
console.log(order.join());
child.disconnect();
await once(child, "exit");
console.log(order.slice(3).join());

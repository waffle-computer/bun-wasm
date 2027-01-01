import readline from "node:readline/promises";
import { letGo } from "./turns.ts";

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
console.log("answer:", await rl.question("Name? "));
rl.close();
await letGo("question");
const child = Bun.spawn(["cat"], { stdin: "inherit", stdout: "inherit" });
console.log("cat:", await child.exited);

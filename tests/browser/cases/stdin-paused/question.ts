import readline from "node:readline/promises";
const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
console.log("answer:", await rl.question("Name? "));
rl.close();
const child = Bun.spawn(["cat"], { stdin: "inherit", stdout: "inherit" });
console.log("cat:", await child.exited);

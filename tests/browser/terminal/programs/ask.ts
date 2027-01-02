import { createInterface } from "node:readline/promises";
const colors = ["red", "green", "greenish"];
const rl = createInterface({
  input: process.stdin,
  output: process.stdout,
  completer: (line: string): [string[], string] => [colors.filter(color => color.startsWith(line)), line],
});
rl.on("SIGINT", () => {
  console.log("\nstopped");
  rl.close();
});
rl.on("history", lines => { if (lines[0] === "secret") lines.shift(); });
console.log(JSON.stringify(await rl.question("Name? ")));
console.log(JSON.stringify(await rl.question("Color? ")));
console.log(JSON.stringify(await rl.question("A long answer to a question that is long by itself, so that both together need more than one row of it all? ")));
console.log(JSON.stringify(await rl.question("Again? ")));
void rl.question("Stop? ");

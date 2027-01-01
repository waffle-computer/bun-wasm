import { createInterface } from "node:readline";
const rl = createInterface({ input: process.stdin, output: process.stdout });
process.stdout.on("resize", () => rl.write(`${process.stdout.columns} `));
rl.question("Columns: ", answer => {
  console.log(`columns ${answer}`);
  rl.close();
});

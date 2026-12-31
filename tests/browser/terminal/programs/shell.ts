import { createInterface } from "node:readline";
const rl = createInterface({ input: process.stdin, output: process.stdout, prompt: "calc> " });
rl.on("line", line => {
  // A program that needs the terminal gets it, and gives it back.
  rl.pause();
  if (line === "ask") {
    process.stdin.setRawMode(false);
    Bun.spawnSync(["bash", "-c", 'read -p "child? " answer; echo "child has $answer"'], { stdio: ["inherit", "inherit", "inherit"] });
    process.stdin.setRawMode(true);
  } else console.log(line.length);
  rl.prompt();
});
rl.on("close", () => console.log("\nbye"));
rl.prompt();

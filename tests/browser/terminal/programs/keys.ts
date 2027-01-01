import readline from "node:readline";
import { ReadStream } from "node:tty";
import { stdin } from "node:process";
readline.emitKeypressEvents(stdin);
stdin.setRawMode(true);
stdin.on("keypress", (text: string | undefined, key: readline.Key) => {
  console.log(JSON.stringify(text), key.name, key.ctrl ? "ctrl" : "");
  if (text !== "q") return;
  stdin.setRawMode(false);
  process.exit(0);
});
console.log("press", process.stdin instanceof ReadStream);

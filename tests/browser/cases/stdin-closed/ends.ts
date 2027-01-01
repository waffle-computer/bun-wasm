import { createInterface } from "node:readline";
const { stdin } = process;
for (const event of ["error", "end", "close"]) stdin.on(event, () => console.log("stdin", event));
createInterface({ input: stdin }).on("line", line => console.log("line", line)).on("close", () => console.log("readline close"));

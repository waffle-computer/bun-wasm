import { fork } from "node:child_process";
const child = fork(new URL("./child.ts", import.meta.url).pathname);
child.on("message", (message: any) => { console.log("got", message.text.length); });
child.on("exit", (code, signal) => console.log("exit", code, signal));

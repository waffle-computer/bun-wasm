/** Writes what the terminal of Linux shows after each session, with this Bun: `bun tests/browser/terminal/native.ts [NAME…]`. */
import { onLinux } from "../native-desk.ts";
import { screenAfter, screenFile, terminalSessions } from "./sessions.ts";

const chosen = process.argv.slice(2);
const names = Object.keys(terminalSessions).filter(name => chosen.length === 0 || chosen.includes(name));
await Promise.all(names.map(name => onLinux("terminal", async desk => {
  await screenFile(name).write(await screenAfter(name, desk));
  console.log(name);
})));

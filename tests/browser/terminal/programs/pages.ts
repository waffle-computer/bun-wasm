/** Shows what comes through the pipe, and takes one key from the terminal that it opens. Without the raw mode no key comes before Enter. */
import { openSync, writeFileSync } from "node:fs";
import tty from "node:tty";

const keys = new tty.ReadStream(openSync("/dev/tty", "r"));
keys.setRawMode(true);
writeFileSync("page-is-raw", "");
console.log((await Bun.stdin.text()).trim());
console.log("key?");
keys.once("data", key => {
  console.log(JSON.stringify(String(key)));
  keys.setRawMode(false);
  process.exit(0);
});

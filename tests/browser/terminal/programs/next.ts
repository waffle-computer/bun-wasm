/** Begins directly after a program that had the raw mode on. In the line mode the terminal itself takes a letter away. */
import { readSync } from "node:fs";
const bytes = new Uint8Array(32);
console.log(`next ${process.argv[2]}:`);
const length = readSync(0, bytes);
console.log(JSON.stringify(new TextDecoder().decode(bytes.subarray(0, length))));

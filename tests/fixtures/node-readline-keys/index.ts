// What keys a terminal's input is, also when it comes in pieces.
import readline from "node:readline";
import { PassThrough } from "node:stream";

const input = new PassThrough();
readline.emitKeypressEvents(input);
let heard: string[] = [];
input.on("keypress", (text: string | undefined, key: readline.Key) => {
  const held = [key.ctrl && "ctrl", key.meta && "meta", key.shift && "shift"].filter(Boolean).join("+");
  heard.push(`${JSON.stringify(text)} ${key.name ?? "-"}${held ? ` ${held}` : ""} ${JSON.stringify(key.sequence)}`);
});
/** Longer than an escape waits for the rest of its sequence. */
const ESCAPE_MS = 700;
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

async function press(what: string, ...pieces: (string | Uint8Array)[]): Promise<void> {
  heard = [];
  for (const piece of pieces) {
    input.write(piece);
    await pause(5);
  }
  if (pieces.at(-1) === "\x1b") await pause(ESCAPE_MS);
  console.log(`${what}: ${heard.join(", ") || "nothing"}`);
}

await press("letters", "aZ9 ?");
await press("control", "\x01\x03\x04\x1a\x00");
await press("editing", "\r\n\t\b\x7f");
await press("arrows", "\x1b[A\x1b[B\x1b[C\x1b[D");
await press("arrows of an application", "\x1bOA\x1bOB\x1bOC\x1bOD");
await press("home and end", "\x1b[H\x1b[F\x1b[1~\x1b[4~");
await press("the rest of that block", "\x1b[2~\x1b[3~\x1b[5~\x1b[6~");
await press("function keys", "\x1bOP\x1b[15~\x1b[24~");
await press("with modifiers", "\x1b[1;5C\x1b[1;2A\x1b[1;3D\x1b[Z\x1bb");
await press("an unknown sequence", "\x1b[99z");
await press("two in one piece", "\x1b[A\x1b[B");
await press("a sequence in two pieces", "\x1b", "[A");
await press("a sequence in three pieces", "\x1b", "[1;5", "C");
await press("a character in two pieces", new Uint8Array([0xe2, 0x82]), new Uint8Array([0xac]));
await press("an emoji in four pieces", new Uint8Array([0xf0]), new Uint8Array([0x9f]), new Uint8Array([0x91]), new Uint8Array([0x8d]));
await press("Japanese and an emoji", "日本👍é");
await press("a pasted text in brackets", "\x1b[200~two\nlines\x1b[201~");
await press("escape", "\x1b");
await press("escape twice", "\x1b\x1b");

input.removeAllListeners("keypress");
await press("nobody listens", "a");
input.on("keypress", text => heard.push(`again ${text}`));
await press("somebody listens again", "b");

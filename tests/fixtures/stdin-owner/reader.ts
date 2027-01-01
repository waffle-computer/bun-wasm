/** One way to read standard input, named by the first argument. `index.ts` runs them all. */
import fs from "node:fs";
import { createInterface } from "node:readline";

const { stdin } = process;
const HELD_MS = 1500;
const say = (text: string) => fs.writeSync(1, `${text}\n`);
const text = (bytes?: Uint8Array) => JSON.stringify(new TextDecoder().decode(bytes));
const open = () => Bun.stdin.stream().getReader();
const settle = () => Bun.sleep(20);
function attempt(name: string, act: () => unknown) {
  try {
    act();
    say(`${name} worked`);
  } catch (error) {
    say(`${name} ${(error as { code?: string }).code}`);
  }
}
/** Reads with the system call, as another program with the same input would. */
function readRest() {
  const bytes = new Uint8Array(20);
  say(`the rest ${text(bytes.subarray(0, fs.readSync(0, bytes)))}`);
}
/** Ends with 77 when only the input keeps the program alive. */
const watch = () => setTimeout(() => process.exit(77), HELD_MS).unref();

const ways: Readonly<Record<string, () => unknown>> = {
  // Nothing comes, and the input stays open.
  "alive: ref": () => stdin.ref(),
  "alive: readable": () => stdin.on("readable", () => {}),
  "alive: read()": () => stdin.read(),
  "alive: a reader reads": () => { void open().read(); },
  async "alive: paused, then ref"() {
    stdin.resume();
    await settle();
    stdin.pause();
    await settle();
    stdin.ref();
  },
  "over: only a stream": () => Bun.stdin.stream(),
  "over: read(0)": () => stdin.read(0),
  "over: ref, unref": () => stdin.ref().unref(),
  "over: unref, resume": () => stdin.unref().resume(),
  "over: ref, pause": () => stdin.ref().pause(),
  "over: ref, destroy": () => stdin.ref().destroy(),
  async "over: read, destroy"() {
    stdin.resume();
    await settle();
    stdin.destroy();
  },
  async "over: canceled"() {
    const reader = open();
    const read = reader.read();
    await settle();
    await reader.cancel();
    reader.releaseLock();
    say(`done ${(await read).done}`);
  },
  async "over: released"() {
    const reader = open();
    reader.read().catch(() => say("refused"));
    await settle();
    reader.releaseLock();
  },

  // "next" comes after READY.
  async "next: canceled read takes nothing"() {
    const reader = open();
    const read = reader.read();
    await settle();
    await reader.cancel();
    reader.releaseLock();
    await read;
    say("READY");
    await Bun.sleep(300);
    readRest();
  },
  async "next: paused stdin takes nothing"() {
    stdin.ref();
    await settle();
    stdin.pause();
    await settle();
    say("READY");
    await Bun.sleep(300);
    readRest();
  },
  "next: ref before the first reader"() {
    stdin.ref();
    setTimeout(() => {
      stdin.on("data", data => say(`data ${text(data)}`));
      say("READY");
    }, 100).unref();
  },
  async "next: from a reader to process.stdin"() {
    const reader = open();
    reader.read().catch(() => say("refused"));
    await settle();
    reader.releaseLock();
    stdin.on("data", data => say(`data ${text(data)}`));
    await settle();
    say("READY");
  },

  // The input is there already.
  async "given: one stream, one lock"() {
    const stream = Bun.stdin.stream();
    say(`shared ${stream === Bun.stdin.stream()} ${Bun.stdin === Bun.stdin}`);
    const reader = stream.getReader();
    for (const name of ["resume", "read", "pause"] as const) attempt(name, () => stdin[name]());
    attempt("readable", () => stdin.on("readable", () => {}));
    attempt("an interface", () => createInterface({ input: stdin }));
    attempt("getReader", () => Bun.stdin.stream().getReader());
    say(await Array.fromAsync(console).then(() => "read", error => `console ${error.code}`));
    reader.releaseLock();
    attempt("released", () => stdin.resume());
    say(`locked ${stream.locked}`);
    attempt("getReader", () => stream.getReader());
    stdin.pause();
    await settle();
    say(`locked ${stream.locked}`);
  },
  async "given: a second reader begins where the first ended"() {
    const reader = open();
    say(`first ${text((await reader.read()).value)}`);
    reader.releaseLock();
    say(`then ${JSON.stringify(await Array.fromAsync(console))}`);
  },
  async "given: after another read"() {
    fs.readSync(0, new Uint8Array(2));
    say(JSON.stringify(await Array.fromAsync(console)));
    readRest();
  },
  "given: destroy leaves it open"() {
    stdin.once("close", readRest);
    stdin.destroy();
  },
  "given: destroyed, and resumed"() {
    stdin.once("close", () => stdin.on("data", data => say(`data ${text(data)}`)).once("end", () => say("end")).resume());
    stdin.destroy();
  },
  "given: what the stream has"() {
    say([stdin.constructor.name, stdin instanceof fs.ReadStream, stdin.isTTY, typeof stdin.setRawMode, typeof stdin.ref, typeof stdin.unref].join(" "));
  },
};

const name = process.argv[2]!;
if (/^(alive|over)/.test(name)) watch();
await ways[name]!();
export {};

// Input that is no terminal: lines, questions, pauses, ends.
import readline from "node:readline";
import { PassThrough } from "node:stream";

const turn = (ms = 5) => new Promise(resolve => setTimeout(resolve, ms));

interface Talk {
  readonly input: PassThrough;
  readonly rl: readline.Interface;
  readonly said: string[];
  shown(): string;
  /** Writes one piece after the other. */
  hear(...pieces: (string | Uint8Array)[]): Promise<void>;
}
function talk(options: Omit<readline.ReadLineOptions, "input"> = {}): Talk {
  const input = new PassThrough(), output = new PassThrough();
  const rl = readline.createInterface({ input, output, ...options });
  const said: string[] = [];
  rl.on("line", line => said.push(line));
  for (const name of ["close", "pause", "resume"]) rl.on(name, () => said.push(`(${name})`));
  return {
    input, rl, said,
    shown: () => written(output),
    async hear(...pieces) {
      for (const piece of pieces) {
        input.write(piece);
        await turn();
      }
    },
  };
}
/** All that was written since the last look. */
function written(output: PassThrough): string {
  let text = "";
  for (let piece = output.read(); piece !== null; piece = output.read()) text += String(piece);
  return text;
}
const show = (what: string, ...values: unknown[]) => console.log(`${what}:`, ...values.map(value => JSON.stringify(value)));

{
  const { input, rl, said, hear } = talk();
  await hear("one\ntw", "o\r", "\nthree\rfour\u2028five\u2029", new Uint8Array([0xe2, 0x82]), new Uint8Array([0xac, 0x0a]), "\ufeffmark\n", "rest");
  input.end();
  await turn();
  show("endings", said, rl.terminal);
}
{
  const { input, said } = talk();
  input.end(new Uint8Array([0x61, 0x0a, 0xe2]));
  await turn();
  show("half a character at the end", said);
}
{
  const { input, rl, said, hear } = talk();
  rl.pause();
  await hear("held\n");
  const before = Array.from(said);
  rl.resume();
  await turn();
  show("pause", before, said);
  rl.close();
  await hear("late\n");
  show("after close", said, input.listenerCount("data"), input.listenerCount("end"), input.listenerCount("error"), input.destroyed);
}
{
  const { rl, said, shown, hear } = talk({ prompt: "$ " });
  rl.prompt();
  rl.question("Name? ", answer => {
    said.push(`name ${answer}`);
    rl.question("Age? ", age => said.push(`age ${age}`));
  });
  rl.question("Ignored? ", answer => said.push(`ignored ${answer}`));
  await hear("Ann\n42\nmore\n");
  show("questions", said, shown(), rl.getPrompt());
  rl.write("written\n");
  show("write", said.at(-1));
  rl.close();
}
{
  const { rl, said, hear } = talk();
  const abort = new AbortController();
  rl.question("Stop? ", { signal: abort.signal }, answer => said.push(`answer ${answer}`));
  abort.abort();
  await hear("line\n");
  show("a question taken back", said);
  rl.close();
}
{
  const abort = new AbortController();
  const { said } = talk({ signal: abort.signal });
  abort.abort();
  await turn();
  show("an interface taken back", said);
}
{
  const { rl, input } = talk();
  input.on("error", () => {});
  rl.on("error", error => show("an error of the input", error.message));
  input.destroy(new Error("broken"));
  await turn();
  rl.close();
}
{
  const { rl } = talk();
  rl.close();
  rl.close();
  for (const use of [() => rl.pause(), () => rl.resume(), () => rl.write("a"), () => rl.question("?", () => {})]) {
    try {
      use();
      console.log("nothing");
    } catch (error) {
      const { name, code, message } = error as NodeJS.ErrnoException;
      show("closed", name, code, message);
    }
  }
}
{
  const input = new PassThrough();
  const rl = readline.createInterface({ input, crlfDelay: Infinity });
  setTimeout(() => input.write("a\r\nb\n"), 5);
  setTimeout(() => input.end("c"), 10);
  const lines: string[] = [];
  for await (const line of rl) lines.push(line);
  show("iteration", lines);
}
{
  const input = new PassThrough();
  const rl = readline.createInterface(input);
  setTimeout(() => input.write("a\nb\nc\n"), 5);
  for await (const line of rl) {
    show("left after", line);
    break;
  }
  await turn();
  show("closed by it", input.listenerCount("data"));
}
{
  const rl = readline.createInterface(new PassThrough());
  const { high, low, size, isPaused } = Reflect.get(rl[Symbol.asyncIterator](), Symbol.for("nodejs.watermarkData"));
  show("watermarks", high, low, size, isPaused);
  rl.close();
}
for (const options of [{ escapeCodeTimeout: Number.NaN }, { tabSize: 0 }, { completer: "no" }, { completer: { a: [1] } }, { history: "no" }, { history: Symbol("s") }, { historySize: -1 }, { historySize: Symbol("s") }, { signal: {} }]) {
  try {
    readline.createInterface({ input: new PassThrough(), ...options } as readline.ReadLineOptions);
    console.log("accepted", options);
  } catch (error) {
    const { name, code, message } = error as NodeJS.ErrnoException;
    show("refused", name, code, message, String(error) === `${name} [${code}]: ${message}`);
  }
}

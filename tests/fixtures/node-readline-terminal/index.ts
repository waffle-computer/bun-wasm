// The editor of a line, on streams that say they are a terminal: what it writes and what it makes of keys.
import readline from "node:readline";
import { PassThrough } from "node:stream";

const COLUMNS = 40;
/** Longer than an escape waits for the rest of its sequence. */
const ESCAPE_MS = 700;
const turn = (ms = 5) => new Promise(resolve => setTimeout(resolve, ms));
const Key = {
  Home: "\x01", Left: "\x02", Interrupt: "\x03", End: "\x04", LineEnd: "\x05", Right: "\x06", Delete: "\x7f", Tab: "\t", CutRight: "\x0b", Clear: "\x0c",
  Next: "\x0e", Previous: "\x10", CutLeft: "\x15", CutWord: "\x17", Paste: "\x19", Stop: "\x1a", Undo: "\x1f", Redo: "\x1e",
  Up: "\x1b[A", Down: "\x1b[B", WordLeft: "\x1bb", WordRight: "\x1bf", CutWordRight: "\x1bd", PastePrevious: "\x1by", DeleteRight: "\x1b[3~",
} as const;
/** All that was written since the last look. */
function written(output: PassThrough): string {
  let text = "";
  for (let piece = output.read(); piece !== null; piece = output.read()) text += String(piece);
  return text;
}
const show = (what: string, ...values: unknown[]) => console.log(`${what}:`, ...values.map(value => JSON.stringify(value)));

function terminal(options: Omit<readline.ReadLineOptions, "input"> = {}) {
  const raw: boolean[] = [];
  const input = Object.assign(new PassThrough(), { isRaw: false, setRawMode(on: boolean) { raw.push(on); input.isRaw = on; } });
  const output = Object.assign(new PassThrough(), { isTTY: true, columns: COLUMNS });
  const rl = readline.createInterface({ input, output, ...options });
  const said: string[] = [];
  rl.on("line", line => said.push(line));
  for (const name of ["close", "pause", "resume", "SIGINT", "history"]) rl.on(name, value => said.push(value === undefined ? `(${name})` : `(${name} ${value})`));
  return {
    input, output, rl, raw, said,
    shown: () => written(output),
    async press(...pieces: (string | Uint8Array)[]) {
      for (const piece of pieces) {
        input.write(piece);
        await turn();
      }
      return [rl.line, rl.cursor];
    },
  };
}

{
  const { rl, press, shown, said, raw } = terminal({ prompt: "> " });
  rl.prompt();
  show("a line", await press("hello"), shown());
  show("in its middle", await press(Key.Home, "x", Key.Right, "y", Key.LineEnd, "z"), shown());
  show("words", await press(Key.WordLeft, Key.CutWordRight, Key.Paste, " and more", Key.CutWord, Key.CutWord, Key.Paste, Key.PastePrevious));
  show("undo", await press(Key.Undo, Key.Undo, Key.Redo));
  show("ends", await press(Key.CutLeft, "abcdef", Key.Left, Key.Left, Key.CutRight, Key.Home, Key.DeleteRight, Key.End));
  shown();
  show("return", await press("\r"), shown(), said);
  show("wide characters", await press("日本👍e\u0301", Key.Left, Key.Delete), rl.getCursorPos(), shown());
  show("an emoji of several", await press("👩\u200d👦🏽\u00ad"), rl.getCursorPos());
  await press(Key.Undo);
  shown();
  show("clear", await press(Key.Clear), shown());
  show("a long line wraps", await press(Key.LineEnd, "0123456789".repeat(5)), rl.getCursorPos());
  shown();
  show("home of a long line", await press(Key.Home), shown());
  await press("\r");
  show("pasted lines", await press("one\ntwo\r\nthree"), said.slice(-6));
  show("a character in two pieces", await press(Key.CutLeft, new Uint8Array([0xe2, 0x82]), new Uint8Array([0xac])));
  show("return and line feed apart", await press("\r", "\n", "x\n"), said.slice(-4));
  rl.close();
  show("closed", said.slice(-2), raw);
}
{
  const { rl, press, said } = terminal({ history: ["newest", "news", "old"], historySize: 4, removeHistoryDuplicates: true });
  show("up", await press(Key.Up), await press(Key.Up, Key.Up), await press(Key.Up), await press(Key.Down));
  show("up from a beginning", await press(Key.CutLeft, "new", Key.Up), await press(Key.Up));
  show("history", await press(Key.CutLeft, "old\r"), await press("fourth\r", "fifth\r"), said);
  rl.close();
}
{
  const words = ["apple", "apply", "banana"];
  const { press, shown, rl } = terminal({ completer: (line: string) => [words.filter(word => word.startsWith(line)), line] });
  show("one completion", await press("b", Key.Tab), shown());
  show("the common part", await press(Key.CutLeft, "a", Key.Tab), shown());
  show("a list", await press(Key.Tab), await press(Key.Tab), shown());
  show("a tab in pasted text", await press(Key.CutLeft, "a\tb"));
  rl.close();
}
{
  const { rl, press, said, output, shown } = terminal();
  rl.question("Name? ", answer => said.push(`name ${answer}`));
  await press("An");
  output.columns = 10;
  output.emit("resize");
  show("resized", shown());
  await press("n\r");
  show("interrupted with a listener", await press("text", Key.Interrupt), said);
  rl.removeAllListeners("SIGINT");
  await press(Key.Interrupt);
  show("interrupted", said.slice(-2), rl.closed);
}
{
  const { rl, press, said } = terminal();
  await press("a", Key.End);
  show("end in a line", rl.closed);
  await press(Key.Delete, Key.End);
  show("end of an empty line", rl.closed, said);
}
{
  const { rl, press, shown } = terminal({ escapeCodeTimeout: 20 });
  await press("ab", "\x1b");
  await turn(ESCAPE_MS);
  show("escape says nothing", await press("[A"), shown());
  rl.write(null, { ctrl: true, name: "u" });
  rl.write("written");
  show("write", rl.line, rl.cursor);
  rl.close();
}
{
  // Two interfaces, one after the other, on the same input.
  const { rl, input, press, raw } = terminal();
  await press("first\r");
  rl.close();
  input.write("ahead");
  await turn();
  const next = readline.createInterface({ input, output: new PassThrough(), terminal: true });
  next.on("line", line => show("the next interface", line));
  await press("\r");
  next.close();
  show("left behind", input.listenerCount("keypress"), input.listenerCount("end"), raw);
}
{
  const out = new PassThrough();
  const calls: unknown[] = [];
  const done = (error?: Error | null) => calls.push(error ?? null);
  calls.push(readline.cursorTo(out, 3), readline.cursorTo(out, 3, 4, done), readline.moveCursor(out, -2, 5), readline.moveCursor(out, 0, 0, done), readline.clearLine(out, 0), readline.clearLine(out, -1), readline.clearLine(out, 1), readline.clearScreenDown(out, done));
  await turn();
  show("cursor", written(out), calls);
  for (const wrong of [() => readline.cursorTo(out, Number.NaN), () => readline.cursorTo(out, "a" as never, 1), () => readline.clearLine(out, 0, 1 as never)]) {
    try {
      wrong();
    } catch (error) {
      const { name, code, message } = error as NodeJS.ErrnoException;
      show("refused", name, code, message);
    }
  }
}

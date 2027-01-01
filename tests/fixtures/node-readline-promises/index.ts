import { PassThrough } from "node:stream";
import { promisify } from "node:util";
import readline from "node:readline";
import promises, { createInterface, Interface, Readline } from "node:readline/promises";

const turn = (ms = 5) => new Promise(resolve => setTimeout(resolve, ms));
/** All that was written since the last look. */
function written(output: PassThrough): string {
  let text = "";
  for (let piece = output.read(); piece !== null; piece = output.read()) text += String(piece);
  return text;
}
const show = (what: string, ...values: unknown[]) => console.log(`${what}:`, ...values.map(value => JSON.stringify(value)));
const failure = (error: unknown) => {
  const { name, code, message, cause } = error as NodeJS.ErrnoException;
  return [name, code, message, cause instanceof Error ? cause.name : cause];
};

show("one module", readline.promises === promises, readline.promises.createInterface === createInterface);
show("names", Object.keys(readline), Object.keys(promises), Interface.name, readline.Interface.name);
{
  const input = new PassThrough(), output = new PassThrough();
  const rl = createInterface({ input, output });
  const first = rl.question("First? ");
  input.write("one\n");
  show("an answer", await first, written(output), rl instanceof Interface);
  const abort = new AbortController();
  const second = rl.question("Second? ", { signal: abort.signal });
  abort.abort("enough");
  show("taken back", await second.catch(failure));
  show("taken back before", await rl.question("Third? ", { signal: AbortSignal.abort() }).catch(failure));
  const left = rl.question("Fourth? ");
  rl.close();
  show("closed", await Promise.race([left.catch(failure), turn(50).then(() => "waits for ever")]));
  show("after close", await rl.question("Fifth? ").catch(failure));
}
{
  const input = new PassThrough();
  const rl = readline.createInterface({ input });
  const answer = promisify(rl.question).call(rl, "Name? ") as Promise<unknown>;
  input.write("Ann\n");
  show("promisify", await answer);
  rl.close();
}
{
  const output = Object.assign(new PassThrough(), { isTTY: true });
  const completer = async (line: string): Promise<[string[], string]> => [["hello"], line];
  const input = new PassThrough();
  const rl = createInterface({ input, output, completer });
  input.write("he\t");
  await turn(20);
  show("a completer that answers later", rl.line);
  rl.close();
}
{
  const output = new PassThrough();
  const cursor = new Readline(output);
  cursor.clearLine(0).cursorTo(1, 2).moveCursor(-1, 1).clearScreenDown();
  show("nothing yet", written(output));
  await cursor.commit();
  show("commit", written(output));
  cursor.clearLine(-1).rollback();
  await cursor.commit();
  show("rollback", written(output));
  new Readline(output, { autoCommit: true }).cursorTo(4);
  await turn();
  show("at once", written(output));
  try {
    new Readline({} as never);
  } catch (error) {
    show("refused", failure(error));
  }
}

for (const position of [Symbol("s"), "1", null, 1.5, Number.NaN]) {
  try {
    new Readline(new PassThrough()).cursorTo(position as number);
  } catch (error) {
    console.log(String(error));
  }
}

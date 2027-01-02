/** Programs that ask questions in the page's terminal, typed at as on Linux. `../terminal/` has the sessions and what Linux showed. */
import assert from "node:assert/strict";
import { deskOf } from "../desk.ts";
import { screenAfter, screenFile, type TerminalDesk, terminalSessions } from "../terminal/sessions.ts";
import type { Tab, Visit } from "./visit.ts";

/** Longer than any step takes, so that only a hang meets it. */
const STEP_MS = 60_000;
const terminalDeskOf = (tab: Tab): TerminalDesk => ({
  ...deskOf(tab, STEP_MS),
  resize: (cols, rows) => tab.page.evaluate(([width, height]) => globalThis.playground!.term.resize(width, height), [cols, rows] as const),
  paste: text => tab.page.evaluate(pasted => globalThis.playground!.term.paste(pasted), text),
});

/** `bun repl` has an editor of its own, which Bun draws otherwise. So this is about what it does. */
async function repl(visit: Visit): Promise<void> {
  const desk = terminalDeskOf(await visit.open("mode=memory"));
  assert.equal(await desk.submit("echo 71 > value.txt; echo 'module.exports = 73' > local.cjs"), 0);
  const left = desk.submit("bun repl");
  await desk.shows("Welcome to Bun");
  await desk.shows({ endsWith: "\n>" });
  await desk.type('Number(require("fs").readFileSync("value.txt", "utf8"))\r');
  await desk.shows({ endsWith: "\n71\n>" });
  await desk.type('require("fs") === require("node:fs")\r');
  await desk.shows({ endsWith: "\ntrue\n>" });
  await desk.type('require("./local.cjs")\r');
  await desk.shows({ endsWith: "\n73\n>" });
  await desk.type('throw Error("repl sentinel")\r');
  await desk.shows("Error: repl sentinel");
  await desk.type("20 + 22\r");
  await desk.shows({ endsWith: "\n42\n>" });
  await desk.type('"日本".length + 5\r');
  await desk.shows({ endsWith: "\n7\n>" });
  await desk.type("\x1b[A\x1b[A + 100\r");
  await desk.shows({ endsWith: "\n142\n>" });
  await desk.type("half\x03");
  await desk.shows({ endsWith: "> half\n>" });
  await desk.type("1000 + 1\r");
  await desk.shows({ endsWith: "\n1001\n>" });
  await desk.type("\x04");
  assert.equal(await left, 0);
  const read = desk.submit('read -p "shell? " answer; echo "shell has $answer"');
  await desk.shows({ endsWith: "\nshell?" });
  await desk.type("typed\r");
  await read;
  await desk.shows("shell? typed\nshell has typed");
}

const sessionCases: Readonly<Record<string, (visit: Visit) => Promise<void>>> = Object.fromEntries(Object.keys(terminalSessions).map(name =>
  [`terminal: ${name}`, async (visit: Visit) => {
    const screen = await screenAfter(name, terminalDeskOf(await visit.open("mode=memory")));
    assert.equal(screen, await screenFile(name).text());
  }]));
export const terminalCases = { ...sessionCases, "terminal: bun repl": repl };

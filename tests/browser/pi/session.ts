/** A session with Pi, the same for a page and for Bun on Linux: install it, start it, let it work, and leave it. */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** A shell on a terminal, in a home folder of its own. */
export interface Desk {
  readonly home: string;
  /** Enters a line at the prompt, and answers its exit status. */
  submit(line: string): Promise<number>;
  /** Presses keys. */
  type(keys: string): Promise<void>;
  /** Waits until the screen has the text, and answers all of it. */
  shows(text: string): Promise<string>;
  read(path: string): Promise<string | undefined>;
  write(path: string, text: string): Promise<void>;
}

const FILES = join(import.meta.dir, "home");
const ENTER = "\r";
const PROMPT = "Change the greeting";
/** Prints nothing at its start that a person would have to wait for, and asks nobody but the provider. */
const PI = "PI_OFFLINE=1 ../tools/node_modules/.bin/pi";

/** Shows why, when the program has ended instead. */
const LISTENS = "until grep -q listening provider.log; do sleep 0.1; kill -0 $! || break; done; grep -q listening provider.log || ! cat provider.log";

/** `tell` hears the name of each step that is over. */
export async function usePi(desk: Desk, tell: (step: string) => void): Promise<void> {
  const { home } = desk;
  const files = readdirSync(FILES, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile());
  for (const { parentPath, name } of files) {
    const path = join(parentPath, name);
    await desk.write(`${home}/${path.slice(FILES.length + 1)}`, readFileSync(path, "utf8"));
  }
  assert.equal(await desk.submit("cd ~/tools && bun install --frozen-lockfile --ignore-scripts"), 0);
  tell("installed");
  assert.equal(await desk.submit(`cd ~ && { bun provider.ts > provider.log 2>&1 & } && ${LISTENS}`), 0);
  assert.equal(await desk.submit(`cd ~/project && ${PI} --version`), 0);
  tell("loaded");

  const left = desk.submit(PI);
  await desk.shows("escape interrupt");
  await desk.shows("three-answers");
  tell("first screen");
  await desk.type(PROMPT);
  await desk.shows(PROMPT);
  await desk.type(ENTER);
  tell("input");
  await desk.shows("First I run the program.");
  tell("provider's answer");
  const command = await desk.shows("exited with code 3");
  for (const part of ["Hello from Bun", "no terminal"]) assert.ok(command.includes(part), `The screen has no ${part}:\n${command}`);
  assert.equal(await desk.read(`${home}/project/said.txt`), "Hello from Bun\n");
  tell("bash tool");
  await desk.shows("All done.");
  assert.equal(await desk.read(`${home}/project/greeting.ts`), 'console.log("Hello from Pi");\n');
  assert.equal(await desk.read(`${home}/provider.log`), "listening\nanswer 1\nanswer 2\nanswer 3\n");
  tell("edit tool");
  await desk.type("/quit");
  await desk.type(ENTER);
  assert.equal(await left, 0);
  assert.equal(await desk.submit("bun greeting.ts > after.txt"), 0);
  assert.equal(await desk.read(`${home}/project/after.txt`), "Hello from Pi\n");
  // The terminal is as it was before: it gives whole lines, and Enter ends one.
  const line = desk.submit("echo reads $((40 + 2)) && read -r typed && echo \"[$typed]\"");
  await desk.shows("reads 42");
  await desk.type(`still a terminal${ENTER}`);
  assert.equal(await line, 0);
  await desk.shows("[still a terminal]");
  tell("exit");
}

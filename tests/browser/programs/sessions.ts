/** What people do with each program first. The projects are in `projects/`, and nothing in them knows where it runs. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Desk } from "../desk.ts";
import type { Session } from "./session.ts";

const ENTER = "\r";
const DOWN = "\x1b[B";
const RIGHT = "\x1b[C";
const WORD_LEFT = "\x1b[1;5D";
const RUBOUT = "\x7f";
const INTERRUPT = "\x03";
/** The line itself doesn't say `shell?`, so who waits for that types to the question, and not before `clear`. */
const SHELL_ASKS = `clear; read -p "shell"'? ' answer; echo "has $answer"`;

async function typescript(session: Session): Promise<void> {
  await session.run("version", "bunx tsc --version");
  await session.run("compile", "bunx tsc -p . --listEmittedFiles");
  await session.run("run", "bun out/main.js; cat out/shapes.d.ts");
  await session.run("compile again", "bunx tsc -p . --listEmittedFiles --extendedDiagnostics | grep -E '^(TSFILE|Files|Errors)'");
  await session.start("watch", "bunx tsc -p . --watch --preserveWatchOutput", "Watching for file changes");
  await session.edit("break a type", "src/main.ts", "side: 3", 'side: "3"');
  await session.logged("watch sees it", "Found 1 error");
  await session.stop("stop watching", "INT");
  await session.run("compile what is wrong", "bunx tsc -p . --noEmit --pretty");
}
async function eslint(session: Session): Promise<void> {
  await session.run("version", "bunx eslint --version");
  await session.edit("make mistakes", "src/late.ts", `  void later("never awaited");\n}\n`, `  later("never awaited");\n}\nconst unused = 1;\n`);
  await session.run("lint", "bunx eslint .");
  await session.run("lint as JSON", `bunx eslint . -f json | bun -e 'console.log((await Bun.stdin.json()).map(file => file.messages.map(one => one.ruleId + ":" + one.line)))'`);
  await session.run("fix", "bunx eslint --fix --cache .; cat src/late.ts");
  await session.edit("repair the promise", "src/late.ts", "  later", "  void later");
  await session.edit("drop the constant", "src/late.ts", "const unused = 1;\n", "");
  await session.run("fixed", "bunx eslint --cache --max-warnings 0 . && echo clean");
}
async function prettier(session: Session): Promise<void> {
  await session.run("version", "bunx prettier --version");
  await session.run("check", "bunx prettier --check .");
  await session.run("write", "bunx prettier --write . && cat src/table.tsx src/style.css README.md");
  await session.run("check again", "bunx prettier --check .");
  await session.run("standard input", "echo 'const a = {b:1,\"c\":[1,2 ,3]}' | bunx prettier --stdin-filepath a.ts");
}
const VERBOSE = "--reporter=verbose 2>&1 | grep -E '✓|×|Tests|Files|written' | sort";
async function vitest(session: Session): Promise<void> {
  const { desk } = session;
  await session.run("run", `bun run test src ${VERBOSE}; cat src/__snapshots__/*`);
  await session.run("run in threads", `bunx vitest run src --pool=threads ${VERBOSE}`);
  await session.run("run in one process", `bunx vitest run src --no-isolate --no-file-parallelism ${VERBOSE}`);
  await session.run("a wrong test", "bunx vitest run wrong");
  await session.run("only some", `bunx vitest run -t 'adds up' --reporter=json > /dev/null; bun -e 'const { numPassedTests, numPendingTests, success } = await Bun.file(".vitest/json/output.json").json(); console.log(numPassedTests, numPendingTests, success)'`);
  await session.use("watch", "bunx vitest --watch --pool=threads src/cart.test.ts", async () => {
    await desk.shows("Waiting for file changes");
    await session.edit("break it", "src/cart.ts", "sum + cents, 0", "sum + cents, 1");
    await desk.shows("Tests  2 failed");
    await desk.type("q");
  });
}
async function webpack(session: Session): Promise<void> {
  await session.run("build", "bun run build", { isCompared: false });
  await session.run("what was built", "bun look.ts");
  await session.start("dev server", "bunx webpack serve --mode development", "compiled successfully");
  await session.run("ask it", `bun -e 'const page = await (await fetch("http://localhost:48231/")).text(); console.log(page); const [, script] = /src="(.*?)"/.exec(page); const code = await (await fetch("http://localhost:48231/" + script)).text(); console.log(code.includes("Hello from webpack"))'`);
  await session.edit("edit", "src/main.ts", "Hello from webpack", "Changed");
  await session.logged("it builds again", "compiled successfully", 2);
  await session.run("ask it again", `bun -e 'const page = await (await fetch("http://localhost:48231/")).text(); const [, script] = /src="(.*?)"/.exec(page); const code = await (await fetch("http://localhost:48231/" + script)).text(); console.log(code.includes("Changed"))'`);
  await session.stop("stop", "INT", false);
}
async function elysia(session: Session): Promise<void> {
  await session.run("its tests", "bun test 2>&1 | grep -v '^bun test'");
  await session.start("start", "bun run dev", "listening on");
  if (session.failed("start")) await session.start("start, not watching", "bun src/index.ts", "listening on");
  await session.run("use it", "bun client.ts");
  await session.edit("edit", "src/app.ts", "Hello from Elysia", "Changed");
  await session.run("it loads again", `n=0; until bun -e 'process.exit(await (await fetch("http://localhost:48301/")).text() === "Changed" ? 0 : 1)' 2>/dev/null || [ $n -gt 50 ]; do sleep 0.2; n=$((n+1)); done; [ $n -le 50 ]`);
  await session.stop("stop", "INT", false);
}
/** Lets a test ask the page in the preview. */
const PROBE = join(import.meta.dir, "../playground/servers/probe.js");
async function express(session: Session): Promise<void> {
  await session.desk.write(`${session.folder}/public/probe.js`, readFileSync(PROBE, "utf8"));
  await session.start("start", "bun run start", "listening");
  await session.run("use it", "bun client.js");
  if (session.preview) {
    const page = await session.preview(48302);
    await page.tells(() => document.title, undefined, title => title === "Chat over websocket");
    await page.click("#say");
    await page.shows("#say", "heard 13");
    await page.says("from the page");
    session.expect("a page in the preview", true);
  }
  await session.stop("stop", "TERM", !session.preview);
}
async function nest(session: Session): Promise<void> {
  await session.run("generate", "bunx nest generate service dogs --no-spec; cat src/dogs/dogs.service.ts src/app.module.ts");
  await session.run("build", "bun run build && ls -R dist");
  await session.start("start", "bun run start", "listening");
  await session.run("use it", "bun client.ts");
  await session.stop("stop", "TERM", false);
  await session.start("start the sources", "bun src/main.ts", "listening");
  await session.run("use the sources", "bun client.ts");
  await session.stop("stop the sources", "TERM");
}
async function drizzle(session: Session): Promise<void> {
  await session.run("generate", "bunx drizzle-kit generate --name first; cat drizzle/*.sql");
  await session.run("migrate and ask", "bun src/main.ts");
  await session.edit("change the schema", "src/schema.ts", "title: text().notNull(),", "title: text().notNull(), pages: integer().default(1),");
  await session.run("generate again", "bunx drizzle-kit generate --name second; tail -n +1 drizzle/*.sql");
  await session.run("check", "bunx drizzle-kit check");
  await session.run("open it again", `bun -e 'import { Database } from "bun:sqlite"; const db = new Database("library.sqlite"); console.log(db.query("select name from sqlite_master order by name").all().map(({ name }) => name).join(), db.query("select count(*) as n from __drizzle_migrations").get())'`);
}
async function createVite(session: Session): Promise<void> {
  const { desk } = session;
  await session.run("folder", `mkdir -p ${session.folder}; cd ${session.folder}`);
  await session.use("answer its questions", "bun create vite@9.4.2", async () => {
    await desk.shows("Project name");
    await desk.type(`my-app${ENTER}`);
    await desk.shows("Select a framework");
    await desk.type(ENTER);
    await desk.shows("Select a variant");
    await desk.type(ENTER);
    await desk.shows("Add Vite DevTools");
    await desk.type(ENTER);
    await desk.shows("Install with");
    await desk.type(`${DOWN}${ENTER}`);
    await desk.shows("Done. Now run");
  });
  await session.run("its files", "cd my-app && ls -A . src && cat package.json");
  await session.run("install", "bun install", { isCompared: false });
  await session.run("build", "bun run build", { isCompared: false });
  await session.run("what was built", "ls dist && grep -c '<script' dist/index.html");
}

const SEND_LOOKS = 30;
const LOOK_MS = 100;
const MOST_PRESSES = 30;
/** Gemini CLI takes Enter for a new line when it comes within 30 ms of a letter, as in pasted text. No hand is that fast. */
const HAND_MS = 200;
/** Gemini CLI has the text when its input is empty again or it has gone on. Until it has drawn a frame it drops Enter, and a person presses again. */
async function sendToGemini(desk: Desk, text: string): Promise<void> {
  const isSent = (screen: string): boolean => screen.includes("Type your message") || screen.includes("Allow execution");
  await desk.type(text);
  await desk.shows(text);
  for (let look = 0; look < MOST_PRESSES * SEND_LOOKS; look++) {
    const screen = await desk.shows("");
    if (look > 0 && isSent(screen)) return;
    if (!screen.includes(text)) break; // It has ended, or asks something else: Enter would answer that.
    if (look % SEND_LOOKS === 0) await desk.type(ENTER);
    await Bun.sleep(LOOK_MS);
  }
  throw new Error(`Gemini CLI did not take ${JSON.stringify(text)}:\n${await desk.shows("")}`);
}

async function gemini(session: Session): Promise<void> {
  const { desk, folder } = session;
  const GEMINI = "../../node_modules/.bin/gemini";
  await session.start("provider", "bun provider.ts", "listening");
  await session.run("settings", `cd home/project; export GEMINI_CLI_HOME=${folder}/home GEMINI_API_KEY=not-a-secret GOOGLE_GEMINI_BASE_URL=http://localhost:48304`);
  await session.run("version", `${GEMINI} --version`);
  await session.use("work with it", `${GEMINI} -m gemini-2.5-flash`, async () => {
    await desk.shows("Type your message");
    await sendToGemini(desk, "Change the greeting");
    await desk.shows("Allow execution");
    await desk.type(ENTER);
    await desk.shows("Apply this change");
    await desk.type(ENTER);
    await desk.shows("All done.");
    await desk.type("/quit");
    await desk.shows("> /quit"); // The suggestion is there after "/q" already.
    await desk.shows("Exit the cli");
    await Bun.sleep(HAND_MS);
    await desk.type(ENTER);
  });
  await session.run("what it did", "cat said.txt; bun greeting.ts; cat ../../log.txt");
  await session.run("without a terminal", `echo 'console.log("Hello from Bun");' > greeting.ts; echo "Change the greeting" | ${GEMINI} -m gemini-2.5-flash --yolo --output-format json | bun -e 'const { response, stats } = await Bun.stdin.json(); console.log(response, stats.tools.totalCalls, stats.tools.totalFail)'`);
  await session.run("back", `cd ${folder}`);
  await session.stop("stop the provider", "TERM", false);
}
/**
 * The same questions with four packages: a text that is corrected, a choice, several choices, a secret, yes, and Ctrl+C at the last one.
 * Enquirer pauses its closed interface at Ctrl+C, which Bun 1.4.5 and Node answer with an error. So it gets Enter there.
 */
async function questions(session: Session): Promise<void> {
  const { desk } = session;
  const packages = [["clack", ENTER, INTERRUPT], ["inquirer", ENTER, INTERRUPT], ["prompts", `${RIGHT}${ENTER}`, INTERRUPT], ["enquirer", "y", ENTER]] as const;
  for (const [name, yes, last] of packages) {
    await session.use(name, `clear; bun src/${name}.ts`, async () => {
      await desk.shows("Name?");
      await desk.type(`first oen${RUBOUT}${RUBOUT}`);
      await desk.type(`ne${WORD_LEFT}${RUBOUT}-${ENTER}`);
      await desk.shows("Kind?");
      await desk.type(DOWN);
      await desk.type(ENTER);
      await desk.shows("Tools?");
      await desk.type(" ");
      await desk.type(`${DOWN}${DOWN}`);
      await desk.type(" ");
      await desk.type(ENTER);
      await desk.shows("Secret?");
      await desk.type(`日本${ENTER}`);
      await desk.shows("Go?");
      await desk.type(yes);
      await desk.shows("Again?");
      await desk.type("half");
      await desk.type(last);
    });
    session.expect(`${name} on the screen`, true, (await desk.shows("$")).trim());
    // It gave the terminal back: the shell's own `read` shows what is typed.
    await session.use(`the shell after ${name}`, SHELL_ASKS, async () => {
      await desk.shows("shell?");
      await desk.type(`typed${ENTER}`);
    });
    session.expect(`its screen after ${name}`, true, (await desk.shows("$")).trim());
  }
}
/** A program in raw mode is saved with a mistake. Then Ctrl+C is for `tsx`, which waits for the next change. */
async function tsx(session: Session): Promise<void> {
  const { desk } = session;
  const next = 'console.log("version 2");\nthrow new Error("a mistake");\n';
  // It ends with 2, or with 1 when it hasn't seen yet that the program is gone. Here it only has to end.
  await session.use("watch", "bunx tsx watch src/app.ts || true", async () => {
    await desk.shows("version 1");
    // It doesn't say when it begins to watch, so the file is saved until it has seen that.
    const save = () => void desk.write(`${session.folder}/src/app.ts`, next);
    const saving = setInterval(save, 1000);
    await desk.shows("a mistake").finally(() => clearInterval(saving));
    await desk.type(INTERRUPT);
  });
  await session.use("the shell after it", SHELL_ASKS, async () => {
    await desk.shows("shell?");
    await desk.type(`typedx${RUBOUT}${ENTER}`);
  });
  session.expect("its screen", true, (await desk.shows("$")).trim());
}

export interface Program {
  readonly use: (session: Session) => Promise<void>;
  /** `false` when the program makes its project itself. */
  readonly hasProject?: boolean;
}
export const sessions: Readonly<Record<string, Program>> = {
  typescript: { use: typescript },
  eslint: { use: eslint },
  prettier: { use: prettier },
  vitest: { use: vitest },
  webpack: { use: webpack },
  elysia: { use: elysia },
  express: { use: express },
  nest: { use: nest },
  drizzle: { use: drizzle },
  gemini: { use: gemini },
  questions: { use: questions },
  tsx: { use: tsx },
  "create-vite": { use: createVite, hasProject: false },
};

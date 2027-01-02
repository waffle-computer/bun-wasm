// How long a child with a channel keeps its parent alive, and what the parent hears when the child leaves.
import { fork, spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const file = Bun.fileURLToPath(import.meta.url);
const APIS = ["Bun.spawn", "spawn"] as const;
type Api = typeof APIS[number];
const [, , role, ...args] = process.argv;
/** Much longer than everything else here takes. */
const LONG_MS = 20_000;
const pause = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

const children: Record<string, () => void> = {
  "until its parent is gone"() {
    process.on("message", () => {});
    process.on("disconnect", () => process.exit());
    setTimeout(() => {}, LONG_MS);
  },
  "for a moment"() { setTimeout(() => {}, 300); },
  "for a while"() { setTimeout(() => {}, 4000); },
  "sends the last message"() { process.send!("the last message"); process.exit(3); },
  quits() {},
  marks() { writeFileSync(args[0]!, ""); },
};

/** Programs that let go of a child. When they end tells whether they have waited for it. */
interface Loose { child: string; options?: object; act?(child: ChildProcess): void }
const loose: Record<string, Loose> = {
  "an idle channel": { child: "until its parent is gone" },
  "a channel with a listener": { child: "until its parent is gone", act: child => { if ("on" in child) child.on("message", () => {}); } },
  "a message on its way": { child: "until its parent is gone", act: child => { child.send({ large: "x".repeat(3_000_000) }, error => console.log("sent:", error)); } },
  "taken back": { child: "for a moment", act: child => child.ref() },
  "a timeout": {
    // SIGTERM can make onExit race the parent's exit. SIGCONT leaves the child running
    // so only the timeout can keep the parent alive after unref().
    child: "for a while", options: { timeout: 2000, killSignal: "SIGCONT", ipc: undefined, stdio: ["ignore", "ignore", "ignore"] },
    act() { setTimeout(() => console.log("the timeout keeps it alive"), 1000).unref(); },
  },
};
function start(api: Api, name: string, options: object = {}): ChildProcess {
  const command = [process.execPath, file, name], stdio = ["ignore", "ignore", "ignore"];
  if (api === "spawn") return spawn(command[0]!, command.slice(1), { stdio: stdio.concat("ipc") as [], ...options });
  return Bun.spawn({ cmd: command, stdio: stdio as [], ipc() {}, ...options }) as unknown as ChildProcess;
}
function letGo(api: Api, { child: name, options, act }: Loose): void {
  let isOver = false;
  const child = start(api, name, { ...options, onExit: () => { isOver = true; } });
  if (api === "spawn") child.on("exit", () => { isOver = true; });
  child.unref();
  act?.(child);
  process.on("exit", () => console.log(isOver ? "waited for the child" : "left before the child"));
}

/**
 * The child has left before this program looks, so the message and the exit are there at the same time.
 * A `send` of the program finds nobody then.
 */
async function lastMessage(api: Api, serialization: "json" | "advanced", isAnswered: boolean, pause: Promise<void>): Promise<string> {
  const seen: string[] = [], over = Promise.withResolvers<void>();
  const ended = (what: string) => { seen.push(what); setTimeout(over.resolve, 50); };
  const child = start(api, "sends the last message", { serialization, ipc: (message: string) => seen.push(message), onExit: (_: unknown, code: number) => ended(`onExit ${code}`) });
  if (api === "spawn") child.on("message", message => seen.push(String(message))).on("exit", code => ended(`exit ${code}`));
  else void (child as unknown as { exited: Promise<number> }).exited.then(code => seen.push(`exited ${code}`));
  await pause;
  if (isAnswered) {
    child.send("x".repeat(2 ** 20));
    child.send("a small one", () => {});
  }
  await over.promise;
  return `${api}, ${serialization}${isAnswered ? ", answered" : ""}: ${seen.join(", ")}`;
}

async function unfinished(): Promise<void> {
  const uncaught = (error: Error) => console.log("uncaught:", error.message);
  process.on("uncaughtException", uncaught);
  const large = Buffer.alloc(2 ** 20);
  const left = Promise.withResolvers<number | null>();
  const child = Bun.spawn({ cmd: [process.execPath, file, "quits"], stdio: ["ignore", "ignore", "ignore"], ipc() {}, onExit: (_, code) => left.resolve(code) });
  child.send(large);
  console.log("Bun.spawn:", await left.promise);
  const forked = fork(file, ["quits"], { serialization: "advanced" });
  const errors: unknown[] = [];
  forked.on("error", error => errors.push((error as { code?: string }).code));
  forked.send(large);
  const [code] = await once(forked, "exit");
  await pause(50);
  console.log("fork:", code, errors);
  forked.send("late");
  await pause(50);
  console.log("a message after that:", errors);
  process.off("uncaughtException", uncaught);
}

async function throwing(): Promise<void> {
  const uncaught = Promise.withResolvers<Error>();
  process.once("uncaughtException", uncaught.resolve);
  const child = Bun.spawn({ cmd: [process.execPath, file, "quits"], stdio: ["ignore", "ignore", "ignore"], onExit() { throw new Error("of onExit"); } });
  console.log("exited:", await child.exited, "uncaught:", (await uncaught.promise).message, "code:", child.exitCode);
}

async function listeners(): Promise<void> {
  const folder = mkdtempSync(join(tmpdir(), "lifetime-")), mark = join(folder, "started");
  const cmd = [process.execPath, file, "marks", mark];
  const outcome = (act: () => unknown) => {
    try { act(); return "accepted"; }
    catch (error) { return `${(error as { code?: string }).code}: ${(error as Error).message}`; }
  };
  const failing = { cmd, ipc() {}, get onDisconnect(): undefined { throw new Error("of the getter"); } };
  console.log("a getter:", outcome(() => Bun.spawn(failing)));
  for (const name of ["onDisconnect", "onExit"]) for (const value of [1, false, {}]) {
    console.log(name, value, outcome(() => Bun.spawn({ cmd, ipc() {}, [name]: value })), "|", outcome(() => Bun.spawnSync({ cmd, [name]: value })));
  }
  await pause(500);
  console.log("started:", existsSync(mark));
  let reads = 0;
  const child = Bun.spawn({ cmd, ipc() {}, get onDisconnect() { reads += 1; return undefined; } });
  await child.exited;
  console.log("started:", existsSync(mark), "reads:", reads);
  rmSync(folder, { recursive: true });
}

async function main(): Promise<void> {
  const runs = Object.keys(loose).flatMap(name => APIS.map(api => ({ name, api, run: Bun.spawn({ cmd: [process.execPath, file, "lets go", api, name], stdout: "pipe" }) })));
  for (const { name, api, run } of runs) console.log(`${name}, ${api}:`, (await run.stdout.text()).trim().split("\n").join(", "));
  console.log("== the last message");
  const forms = APIS.flatMap(api => (["json", "advanced"] as const).map(serialization => ({ api, serialization })));
  for (const isAnswered of [false, true]) {
    // Once all four have started. Nothing is read between this and what follows it.
    const pause = Promise.resolve().then(() => Bun.sleepSync(2000));
    const reports = await Promise.all(forms.map(({ api, serialization }) => lastMessage(api, serialization, isAnswered, pause)));
    console.log(reports.join("\n"));
  }
  console.log("== a message that is on its way when the child leaves");
  await unfinished();
  console.log("== an onExit that throws");
  await throwing();
  console.log("== the listeners of Bun.spawn");
  await listeners();
}

if (role === "lets go") letGo(args[0] as Api, loose[args[1]!]!);
else if (role) children[role]!();
else await main();

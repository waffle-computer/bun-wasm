// The children of a watched program, and one that is the child of another.
import { fork } from "node:child_process";
import { type Lab, runCases } from "./lab.ts";

const STAYS = "; setInterval(() => {}, 1000)";
const LISTENS = `process.on("message", message => process.send("heard " + message))`;
/** Only the end of a hang. */
const LIMIT_MS = 20_000;

/** The watched program `child.ts` as the child of this one. */
function open(lab: Lab, source: string) {
  lab.put("child.ts", source);
  const child = fork("child.ts", [], { cwd: lab.folder, execArgv: ["--watch", "--no-clear-screen"] });
  const messages: unknown[] = [];
  child.on("message", message => { messages.push(message); });
  child.on("disconnect", () => { messages.push("disconnect"); });
  const over = new Promise(resolve => { child.on("exit", resolve); });
  return {
    child,
    async gets(message: string) {
      const end = Date.now() + LIMIT_MS;
      while (!messages.includes(message) && Date.now() < end) await Bun.sleep(5);
      console.log(" ", messages.splice(0).join());
    },
    async close() {
      child.kill("SIGKILL");
      await over;
    },
  };
}

async function keepsItsChannel(lab: Lab, first: string) {
  const { child, gets, close } = open(lab, first);
  await gets("one");
  lab.put("child.ts", `process.send("two"); ${LISTENS}`);
  await gets("two");
  child.send("hello");
  await gets("heard hello");
  await close();
}

await runCases({
  async "a channel goes on"(lab) {
    await keepsItsChannel(lab, `process.send("one"); ${LISTENS}`);
  },
  async "a channel goes on after process.exit()"(lab) {
    await keepsItsChannel(lab, `process.on("SIGTERM", () => process.exit(0)); process.send("one"); ${LISTENS}`);
  },
  async "a channel that the child has closed"(lab) {
    const { gets, close } = open(lab, `process.send("one", () => process.disconnect())${STAYS}`);
    await gets("disconnect");
    lab.put("child.ts", `require("node:fs").writeFileSync("two", "")${STAYS}`);
    await lab.appears("two");
    await close();
  },
  async "a channel that the parent has closed"(lab) {
    const { child, gets, close } = open(lab, `process.on("disconnect", () => require("node:fs").writeFileSync("alone", "")); process.send("one")${STAYS}`);
    await gets("one");
    child.disconnect();
    await lab.appears("alone");
    lab.put("child.ts", `require("node:fs").writeFileSync("two", "")${STAYS}`);
    await lab.appears("two");
    await close();
  },
  async "workers end, and other children go on"(lab) {
    const source = (round: number) => `
      import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
      function stat(pid) {
        try { return readFileSync("/proc/" + pid + "/stat", "latin1").split(") ")[1].split(" "); }
        catch { return []; }
      }
      const isEnded = pid => { const [state, parent] = stat(pid); return state === "Z" && Number(parent) === process.pid; };
      if (!existsSync("pid")) {
        const { pid } = Bun.spawn([process.execPath, "-e", "setInterval(() => {}, 1000)"], { stdio: ["ignore", "ignore", "ignore"] });
        writeFileSync("pid", String(pid));
      }
      const child = Number(readFileSync("pid", "utf8"));
      const over = new Worker("./short.ts");
      await new Promise(resolve => over.addEventListener("close", resolve));
      const workers = [new Worker("./worker.ts"), new Worker("./worker.ts")];
      await Promise.all(workers.map(worker => new Promise(resolve => { worker.onmessage = resolve; })));
      workers[0].terminate();
      const ended = readdirSync("/proc").filter(name => Number(name) > 0 && Number(name) !== child && isEnded(name));
      console.log(${round}, "ended:", ended.length > 1 ? ended.length : "none left", "child:", stat(child)[0] === "Z" ? "ended" : "runs");
      process.on("SIGUSR2", () => { process.kill(child, "SIGKILL"); process.exit(0); });
      setInterval(() => {}, 1000);`;
    lab.put("worker.ts", `postMessage("up"); setInterval(() => {}, 1000)`);
    lab.put("short.ts", "");
    lab.put("a.ts", source(1));
    lab.start(["--watch", "a.ts"]);
    for (const round of [1, 2, 3]) {
      await lab.hears(`${round} ended: none left child: runs\n`);
      lab.put("a.ts", source(round + 1));
    }
    await lab.hears("4 ended: none left child: runs\n");
    lab.signal("SIGUSR2");
    await lab.ends();
  },
});

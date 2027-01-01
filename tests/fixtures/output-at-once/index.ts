// What a program prints is out before anybody can hear from the program in another way, and stays when it is killed.
import { spawn, spawnSync } from "node:child_process";

const file = Bun.fileURLToPath(import.meta.url), [, , role, act] = process.argv;
const LINES = 9;
function print(): void { for (let line = 0; line < LINES; line++) console.log(line); }
/** Hears nothing until it is killed. */
function block(): void { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20_000); }
/** More than any buffer takes, with a line that isn't finished. */
const LONG = `${"A".repeat(16_380)}\nAAA`;

const roles: Record<string, () => unknown> = {
  "lines and a message"() { print(); process.send!("ready"); block(); },
  "a line and a message"() { console.log("one"); process.send!("ready"); block(); },
  "long and a message"() { process.stdout.write(LONG); process.send!("ready"); block(); },
  "other streams"() { console.log("out"); console.error("err"); print(); process.stderr.write("err\n"); process.send!("ready"); block(); },
  B() { console.log("B"); },
  "lines and a program"() { print(); spawnSync(process.execPath, [file, "B"], { stdio: "inherit" }); },
  "long and stderr"() { process.stdout.write(LONG); process.stderr.write("B\n"); },
  "long and a program"() { process.stdout.write(LONG); spawnSync(process.execPath, [file, "B"], { stdio: "inherit" }); },
  "lines and a program that still runs"() {
    print();
    spawn(process.execPath, [file, "B"], { stdio: "inherit" }).on("exit", () => console.log("after it"));
  },
  /** The child writes to the output of this program, which prints as soon as it hears from the child. */
  "one output for two"() {
    const child = spawn(process.execPath, [file, act!], { stdio: ["ignore", "inherit", "inherit", "ipc"] });
    child.on("message", () => { console.log("parent"); child.kill("SIGKILL"); });
  },
};

const short = (text: string) => text.replace(/A{16380}/, "A…").trimEnd().split("\n").join(" ");
/** Kills a program at its message, and answers what has come out of it. */
async function killed(name: string): Promise<string> {
  const child = Bun.spawn({ cmd: [process.execPath, file, name], stdout: "pipe", stderr: "pipe", ipc() { child.kill("SIGKILL"); } });
  const [out, err] = await Promise.all([child.stdout.text(), child.stderr.text()]);
  await child.exited;
  return [child.signalCode, short(out), short(err)].filter(Boolean).join(": ");
}

async function main(): Promise<void> {
  for (const name of ["lines and a message", "a line and a message", "long and a message", "other streams"]) {
    console.log(`${name}: ${await killed(name)}`);
    console.log("  one output for two:", short(spawnSync("/bin/sh", ["-c", `"$0" "$@" 2>&1`, process.execPath, file, "one output for two", name], { encoding: "utf8" }).stdout));
  }
  for (const name of ["lines and a program", "long and stderr", "long and a program", "lines and a program that still runs"]) {
    console.log(`${name}:`, short(spawnSync("/bin/sh", ["-c", `"$0" "$@" 2>&1`, process.execPath, file, name], { encoding: "utf8" }).stdout));
  }
}

if (role) await roles[role]!();
else await main();

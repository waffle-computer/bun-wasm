import { readFileSync } from "node:fs";
import os from "node:os";

// node:os says the same as the system's own files. The values belong to the machine.
const said = (file: string) => readFileSync(`/proc/${file}`, "utf8");
console.log(os.release() === said("sys/kernel/osrelease").trim(), os.version() !== "");
const seconds = os.uptime();
console.log(seconds > 0, os.uptime() >= seconds);
console.log(os.loadavg().length, os.loadavg().every(load => load >= 0));
console.log(os.totalmem() === Number(/MemTotal: +(\d+) kB/.exec(said("meminfo"))![1]) * 1024, os.freemem() > 0, os.freemem() <= os.totalmem());

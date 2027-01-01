import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const source = `
export const scanner = {
  version: "1",
  async scan({ packages }: { packages: { name: string }[] }) {
    const level = process.env.VERDICT;
    await Bun.write("scanned.txt", packages.map(pkg => pkg.name).sort().join(","));
    if (level === "pass") return [];
    if (level === "throw") throw new Error("test scanner failed");
    if (level === "exit") process.exit(0);
    return [{ package: "target", level, description: "test advisory" }];
  },
};`;

function run(scanner: string, verdict: string) {
  const cwd = mkdtempSync(join(process.cwd(), "scan-"));
  try {
    const write = (path: string, text: string) => writeFileSync(join(cwd, path), text);
    const dependencies = { target: "file:./target" };
    mkdirSync(join(cwd, "target"));
    write("target/package.json", JSON.stringify({ name: "target", version: "1.0.0" }));
    if (scanner === "provider") {
      mkdirSync(join(cwd, "node_modules/provider"), { recursive: true });
      write("node_modules/provider/package.json", JSON.stringify({ name: scanner, main: "index.ts" }));
      write("node_modules/provider/index.ts", source);
    }
    write("scanner.ts", source);
    write("package.json", JSON.stringify({ name: "fixture", dependencies }));
    write("bunfig.toml", '[install.security]\nscanner = "' + scanner + '"\n');
    const child = Bun.spawnSync([process.execPath, "install"], {
      cwd, env: { ...process.env, VERDICT: verdict }, stdin: "ignore", stdout: "pipe", stderr: "pipe",
    });
    const log = child.stdout.toString() + child.stderr.toString();
    const file = join(cwd, "scanned.txt");
    const scanned = existsSync(file) ? readFileSync(file, "utf8") : "-";
    const installed = existsSync(join(cwd, "node_modules/target/package.json"));
    const message = log.match(/WARNING: target|FATAL: target|test scanner failed|without sending data|could not be found/)?.[0];
    console.log(scanner, verdict, child.exitCode, scanned, installed, message ?? (child.success ? "ok" : log));
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

for (const name of ["./scanner.ts", "provider"]) {
  for (const verdict of ["pass", "warn", "fatal"]) run(name, verdict);
}
run("./scanner.ts", "throw");
run("./scanner.ts", "exit");
run("./missing.ts", "pass");

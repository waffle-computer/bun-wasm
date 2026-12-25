import { expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";

const PORT = 24310;
const LIMIT_MS = 50_000;
/** Ours, and real Bun's. */
const BROKEN = /SyntaxError:|error: Unexpected ;/;
const application = (specifier: string) => `import text from ${JSON.stringify(specifier)} with { type: "text" };
const state = globalThis.hotIdentity ??= { runs: 0, server: null };
const run = ++state.runs;
const server = Bun.serve({ hostname: "127.0.0.1", port: ${PORT}, fetch() {
  return new Response(text, { headers: { "x-pid": String(process.pid), "x-run": String(run), "x-same-server": String(server === state.server) } });
}});
state.server ??= server;
`;

test("bun --hot starts from a broken entry, keeps the last good run when a file goes away, and frees its port", async () => {
  const folder = mkdtempSync("/tmp/hot-");
  const write = (name: string, text: string) => writeFileSync(join(folder, name), text);
  write("entry.ts", "const invalid = ;\n");
  write("page.html", "before");
  const child = spawn(process.execPath, ["--hot", "run", join(folder, "entry.ts")], { cwd: folder, stdio: ["ignore", "pipe", "pipe"] });
  const ended = new Promise(resolve => { child.once("close", resolve); });
  let output = "";
  for (const stream of [child.stdout, child.stderr]) stream.on("data", bytes => { output += String(bytes); });
  const deadline = performance.now() + LIMIT_MS;
  async function until(what: string, check: () => boolean | Promise<boolean>): Promise<void> {
    while (!await check()) {
      if (performance.now() > deadline || child.exitCode !== null) throw new Error(`No ${what}\n${output}`);
      await Bun.sleep(10);
    }
  }
  async function serves(body: string, run: string): Promise<boolean> {
    const answer = await fetch(`http://127.0.0.1:${PORT}/`).catch(() => undefined);
    if (await answer?.text() !== body || answer?.headers.get("x-run") !== run) return false;
    expect(answer.headers.get("x-pid")).toBe(String(child.pid));
    expect(answer.headers.get("x-same-server")).toBe("true");
    return true;
  }
  try {
    await until("syntax error", () => BROKEN.test(output));
    expect(output.split(BROKEN)).toHaveLength(2);
    write("entry.ts", application("./page.html"));
    await until("first page", () => serves("before", "1"));
    rmSync(join(folder, "page.html"));
    await until("error about the page that is gone", () => /ENOENT|Cannot find module|Could not resolve/.test(output));
    expect(await serves("before", "1")).toBe(true);
    write("page.html", "after!");
    await until("new page", () => serves("after!", "2"));
    write("entry.ts", application("./later"));
    await until("error about the missing module", () => /Cannot find module '\.\/later'|Could not resolve: "\.\/later"/.test(output));
    expect(await serves("after!", "2")).toBe(true);
    write("later.ts", "extensionless");
    await until("page from the file that came later", () => serves("extensionless", "3"));
  } finally {
    child.kill("SIGTERM");
    await ended;
    rmSync(folder, { recursive: true, force: true });
  }
  const next = createServer();
  await new Promise<void>((resolve, reject) => { next.once("error", reject); next.listen(PORT, "127.0.0.1", resolve); });
  await new Promise(resolve => { next.close(resolve); });
}, LIMIT_MS + 5_000);

/** Starts the server that the arguments name, and prints what it answers to the requests that every server here gets. */
const PORT = "3137";
const base = `http://127.0.0.1:${PORT}`;
const REQUESTS = [
  "GET /", "GET /items/42?tag=first", "GET /items/7?tag=second", "GET /items/not-a-number?tag=first", "GET /items/42", "GET /missing",
];

const server = Bun.spawn(process.argv.slice(2), { env: { ...process.env, PORT }, stdout: "ignore", stderr: "inherit" });
const ended = server.exited.then(status => { throw new Error(`the server ended with ${status}`); });
ended.catch(() => {});

async function listens(): Promise<void> {
  for (;;) {
    const answer = await Promise.race([fetch(base).catch(() => undefined), ended]);
    if (answer) return;
    await Bun.sleep(50);
  }
}
await listens();
for (const line of REQUESTS) {
  const [method, path] = line.split(" ") as [string, string];
  const answer = await fetch(base + path, { method });
  const text = await answer.text();
  // How a refusal is worded is each framework's own.
  console.log(`${line}: ${answer.status}${answer.ok ? ` ${answer.headers.get("x-framework")} ${text}` : ""}`);
}
server.kill();
await server.exited;

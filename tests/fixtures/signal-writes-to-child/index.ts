// A signal handler that goes on after an await gives a child more than a pipe holds.
const cat = Bun.spawn(["/bin/sh", "-c", "cat >/dev/null; echo drained"], { stdin: "pipe", stdout: "pipe" });
process.on("SIGUSR1", async () => {
  await null;
  cat.stdin.write(new Uint8Array(1 << 20));
  cat.stdin.end();
});
setTimeout(() => process.kill(process.pid, "SIGUSR1"), 300);
console.log((await new Response(cat.stdout).text()).trim(), await cat.exited);

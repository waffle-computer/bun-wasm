const child = Bun.spawn([process.execPath, "-e", 'require("node:fs").writeSync(1, "ready\\n"); for (;;) {}'], {
  stdout: "pipe", stderr: "pipe", timeout: 20_000, killSignal: "SIGKILL",
});
const reader = child.stdout.getReader();
try {
  const ready = await reader.read();
  console.log("child", new TextDecoder().decode(ready.value).trim());
  child.kill("SIGTERM");
  const status = await child.exited;
  if (!("exitedDueToTimeout" in child) || typeof child.exitedDueToTimeout !== "boolean") throw new Error("Missing timeout status");
  console.log("interrupt", status, child.signalCode, child.exitedDueToTimeout);
} finally {
  child.kill("SIGKILL");
  await child.exited;
  await reader.cancel();
  await child.stderr.cancel();
}

export {};

import { existsSync, rmSync } from "node:fs";

// A tight loop never returns to the event loop to flush stdout. Publish readiness
// through the shared filesystem before entering the loop.
const ready = "child-ready";
const program = `require("node:fs").writeFileSync(${JSON.stringify(ready)}, "ready"); for (;;) {}`;
const child = Bun.spawn([process.execPath, "-e", program], {
  stdout: "ignore", stderr: "inherit", timeout: 20_000, killSignal: "SIGKILL",
});
try {
  while (!existsSync(ready)) {
    if (child.exitCode !== null || child.signalCode !== null) throw new Error("Child stopped before entering its loop");
    await Bun.sleep(5);
  }
  console.log("child ready");
  child.kill("SIGTERM");
  const status = await child.exited;
  console.log("interrupt", status, child.signalCode, child.exitedDueToTimeout);
} finally {
  child.kill("SIGKILL");
  await child.exited;
  rmSync(ready, { force: true });
}

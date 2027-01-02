// Leave the exit notification ready for a poll, with nothing to keep the parent alive for it.
const child = Bun.spawn({
  cmd: [process.execPath, "-e", "setTimeout(() => {}, 20000)"],
  stdio: ["ignore", "ignore", "ignore"],
  onExit() { console.log("observed child exit"); },
});
child.unref();
setTimeout(() => {
  child.kill("SIGTERM");
  Bun.sleepSync(200);
  console.log("last timer fired");
}, 200);

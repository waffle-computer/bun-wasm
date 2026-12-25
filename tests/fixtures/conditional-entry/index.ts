import choice from "condition-choice";
console.log("choice", choice);
console.log("exec", JSON.stringify(process.execArgv));
console.log("arguments", process.argv[1].endsWith("/index.ts"), JSON.stringify(process.argv.slice(2)));
if (process.argv[2] === "user-arg") {
  const control = Bun.spawnSync([process.execPath, "./index.ts", "control"]);
  if (control.exitCode !== 0) throw new Error(control.stderr.toString());
  process.stdout.write(control.stdout);
}

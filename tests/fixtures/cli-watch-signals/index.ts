import { runCases } from "./lab.ts";

const STAYS = "; setInterval(() => {}, 1000)";

await runCases({
  async "signals"(lab) {
    lab.put("a.ts", `process.on("exit", () => console.log("exit")); console.log("one")${STAYS}`);
    lab.start(["--watch", "a.ts"]);
    await lab.hears("one\n");
    await lab.stays();
    lab.signal("SIGINT");
    await lab.ends();
    console.log("  left:", JSON.stringify(lab.rest));
  },
  async "a signal after the end"(lab) {
    lab.put("a.ts", `console.log("one")`);
    lab.start(["--watch", "a.ts"]);
    await lab.hears("one\n");
    lab.signal("SIGTERM");
    await lab.ends();
  },
  async "a signal with a listener"(lab) {
    lab.put("a.ts", `process.once("SIGINT", () => console.log("heard")); console.log("one")${STAYS}`);
    lab.start(["--watch", "a.ts"]);
    await lab.hears("one\n");
    lab.signal("SIGINT");
    await lab.hears("heard\n");
    await lab.stays();
    lab.signal("SIGINT");
    await lab.ends();
  },
  async "listeners before a restart"(lab) {
    const listens = (signal: string, act: string) => `process.on("exit", code => console.log("exit", code)).on("${signal}", (name, number) => { console.log(name, number); ${act} }); console.log("up")${STAYS}`;
    lab.put("a.ts", listens("SIGTERM", ""));
    lab.start(["--watch", "a.ts"]);
    await lab.hears("up\n");
    lab.put("a.ts", listens("SIGTERM", "process.exit(5)"));
    await lab.hears("SIGTERM 15\nup\n");
    lab.put("a.ts", `console.log("last")`);
    await lab.hears("SIGTERM 15\nexit 5\nlast\n");
  },
  async "a chosen signal"(lab) {
    lab.put("a.ts", `process.on("SIGTERM", () => console.log("no")).on("SIGUSR2", () => console.log("yes")); console.log("up")${STAYS}`);
    lab.start(["--watch", "--watch-kill-signal=sigusr2", "a.ts"]);
    await lab.hears("up\n");
    lab.put("a.ts", `console.log("last")`);
    await lab.hears("yes\nlast\n");
  },
  async "an unknown signal"(lab) {
    lab.put("a.ts", "");
    lab.start(["--watch", "--watch-kill-signal", "nope", "a.ts"]);
    await lab.hears("Unknown signal: nope");
    await lab.ends();
  },
});

import { runCases } from "./lab.ts";

const PORT = 20_000 + (process.pid % 20_000);

await runCases({
  async "errors"(lab) {
    lab.put("b.ts", "let x = ;");
    lab.put("a.ts", `import "./b"; console.log("whole")`);
    lab.start(["--watch", "a.ts"]);
    await lab.hears("Unexpected ;");
    await lab.stays("a syntax error");
    lab.put("b.ts", `setTimeout(() => console.log("a timer"), 20); throw new Error("thrown")`);
    await lab.hears("error: thrown");
    await lab.stays("a thrown error");
    lab.put("b.ts", `setTimeout(() => { void Promise.reject(new Error("rejected")) }, 1)`);
    await lab.hears("error: rejected");
    await lab.stays("a rejection");
    lab.put("b.ts", `process.on("uncaughtException", error => console.log("caught", error.message)); setTimeout(() => { throw new Error("later") }, 1); setTimeout(() => console.log("goes on"), 30)`);
    await lab.hears("caught later\ngoes on\n");
    lab.put("b.ts", "");
    await lab.hears("whole\n");
  },
  async "a server"(lab) {
    const source = (round: string, more = "") => `Bun.serve({ port: ${PORT}, fetch: () => new Response("${round}") }); console.log("up ${round}"); ${more}`;
    const answer = async () => (await fetch(`http://localhost:${PORT}/`)).text();
    lab.put("a.ts", source("one"));
    lab.start(["--watch", "a.ts"]);
    await lab.hears("up one\n");
    console.log("  answers", await answer());
    lab.put("a.ts", source("two", `setTimeout(() => { throw new Error("after the start") }, 1)`));
    await lab.hears("up two\n");
    await lab.hears("error: after the start");
    console.log("  answers", await answer());
    lab.put("a.ts", source("three"));
    await lab.hears("up three\n");
    console.log("  answers", await answer());
  },
  async "the screen"(lab) {
    lab.put("a.ts", `console.log("one")`);
    lab.start(["--watch", "a.ts"], { FORCE_COLOR: "1", NO_COLOR: "" });
    await lab.hears("one\n");
    lab.put("a.ts", `console.log("two")`);
    await lab.hears("\x1b[2J\x1b[3J\x1b[H");
    await lab.hears("two\n");
  },
  async "the screen stays"(lab) {
    lab.put("a.ts", `console.log("one")`);
    lab.start(["--watch", "--no-clear-screen", "a.ts"], { FORCE_COLOR: "1", NO_COLOR: "" });
    await lab.hears("one\n");
    lab.put("a.ts", `console.log("two")`);
    await lab.hears("two\n");
  },
  async "tests"(lab) {
    lab.put("v.ts", "export const v = 1");
    lab.put("a.test.ts", `import { expect, test } from "bun:test"; import { v } from "./v"; test("v", () => expect(v).toBe(1)); process.on("exit", () => console.log("exit"))`);
    lab.start(["test", "--watch"]);
    await lab.hears("1 pass");
    await lab.stays();
    lab.put("v.ts", "export const v = 2");
    await lab.hears("1 fail");
    lab.put("a.test.ts", `import { test } from "bun:test"; test("t", () => {)`);
    await lab.hears("rror");
    await lab.hears("Ran ");
    lab.put("a.test.ts", `import { test } from "bun:test"; test("t", () => {})`);
    await lab.hears("1 pass");
    await lab.stays();
    lab.signal("SIGTERM");
    await lab.ends();
  },
});

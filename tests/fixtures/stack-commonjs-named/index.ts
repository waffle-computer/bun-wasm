// A printed error names the program's functions of a CommonJS module, also one that is called like a function of the runtime, and no function of the runtime.
import { createRequire } from "node:module";

interface Library {
  reportFailure(): Error;
  runTimers(): Error;
  later(report: () => void): void;
}
const { reportFailure, runTimers, later } = createRequire(import.meta.url)("./lib.cts") as Library;
const ofRuntime = /__bunwasm|runInContext|runOneTimer|runDueTimer|evaluateModule|executeAsync|callListeners/;

function show(label: string, error: Error) {
  const text = Bun.inspect(error);
  const names = ["reportFailure", "runTimers", "reportLater"].filter(name => text.includes(`at ${name} (`));
  console.log(`${label}:`, names.join(" < "), ofRuntime.exec(text)?.[0] ?? "no function of the runtime");
}

show("module", reportFailure());
show("module, nested", runTimers());
await new Promise<void>(done => later(() => { show("an error of an ES module, called by a CommonJS timer", new Error("called")); done(); }));
await new Promise<void>(done => later(() => { show("timer", runTimers()); done(); }));
await new Promise<void>(done => process.nextTick(() => { show("tick", reportFailure()); done(); }));

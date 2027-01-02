// After an error that nothing claims, the loop runs the immediates that are queued and the timers that
// are due by then, and stops before its next iteration.
process.on("beforeExit", () => console.log("beforeExit"));
reportError(new Error("nobody claims this"));
setTimeout(() => console.log("due"), 1);
setTimeout(() => console.log("due too"), 2);
setTimeout(() => console.log("not due"), 100);
setImmediate(() => console.log("immediate"));
Bun.sleepSync(20);
console.log("end of the module");

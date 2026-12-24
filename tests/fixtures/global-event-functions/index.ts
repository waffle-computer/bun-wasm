// The global object takes listeners and events, and a reported error goes on as an uncaught one.
const seen: unknown[] = [];
const listener = (event: Event) => { seen.push(event.type); };
addEventListener("own", listener);
addEventListener("own", { handleEvent: event => { seen.push(event.type.length); } }, { once: true });
console.log(dispatchEvent(new Event("own")), dispatchEvent(new Event("own")), seen);
removeEventListener("own", listener);
dispatchEvent(new Event("own"));
console.log(seen.length);
addEventListener("stopped", event => event.preventDefault());
console.log(dispatchEvent(new Event("stopped", { cancelable: true })));
console.log(postMessage("nobody listens", "*"), onmessage, onerror);
for (const name of ["addEventListener", "removeEventListener", "dispatchEvent", "postMessage", "reportError"]) {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, name);
  console.log(name, typeof descriptor?.value, descriptor?.writable, descriptor?.configurable);
}
const onError = (error: Error) => console.log("reported", error.message);
process.on("uncaughtException", onError);
reportError(new Error("one"));
process.off("uncaughtException", onError);
reportError(new Error("two"));
console.log("goes on");
setTimeout(() => console.log("and on"), 1);
// Due by the time the loop would begin, and still never run.
Bun.sleepSync(20);

// A program that comes to its end by itself: what its 'exit' listener leaves behind says nothing any more.
const say = (what: string) => console.log(what);

process.on("exit", code => {
  say(`exit ${code}`);
  void Promise.resolve().then(() => say("a microtask of an exit listener"));
  process.nextTick(() => say("a tick of an exit listener"));
  setTimeout(() => say("a timer of an exit listener"), 0);
  setInterval(() => say("an interval of an exit listener"), 1);
  queueMicrotask(() => { throw new Error("nobody hears of this"); });
});
process.exitCode = 4;
say("the end");

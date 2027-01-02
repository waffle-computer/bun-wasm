// process.exit() never returns: 'exit' listeners run, and nothing else of the program after them.
const say = (what: string) => console.log(what);

process.on("exit", code => {
  say(`exit ${code}`);
  void Promise.resolve().then(() => say("a microtask of an exit listener"));
  process.nextTick(() => say("a tick of an exit listener"));
});
setTimeout(() => say("a timer"), 0);
setImmediate(() => say("an immediate"));
void Promise.resolve().then(() => say("a microtask"));

function leave(): never {
  try {
    process.exit(3);
  } catch {
    say("caught");
  } finally {
    say("finally");
  }
  throw new Error("process.exit() returned");
}

async function run(): Promise<void> {
  await null;
  say("before");
  try {
    leave();
  } finally {
    say("an outer finally");
  }
}
run().then(() => say("then"), () => say("rejected"));

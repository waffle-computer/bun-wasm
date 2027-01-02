const { AsyncLocalStorage, AsyncResource }: typeof import("node:async_hooks") = require("node:async_hooks");

const als = new AsyncLocalStorage<string | { id: number }>();
const other = new AsyncLocalStorage<{ inner: number }>();
const log = (label: string) => console.log(label, JSON.stringify(als.getStore()), JSON.stringify(other.getStore()));

async function handle(id: number) {
  log(`start ${id}`);
  await new Promise<void>(resolve => setTimeout(resolve, 5 * id));
  log(`after sleep ${id}`);
  await Promise.resolve();
  other.run({ inner: id }, () => log(`nested ${id}`));
  await null;
  log(`end ${id}`);
}

log("outside");
// Register the shortest timer first. A pause between registrations can only move later deadlines further out.
als.run("timer", () => setTimeout(() => log("in timer"), 1));
const done = [
  als.run({ id: 1 }, () => handle(1)),
  als.run({ id: 2 }, () => handle(2)),
];
als.run("tick", () => process.nextTick(() => log("in tick")));
als.run("immediate", () => setImmediate(() => log("in immediate")));
als.run("then", () => Promise.resolve().then(() => log("in then")));
const resource = als.run("resource", () => new AsyncResource("demo"));
const bound = als.run("bound", () => AsyncLocalStorage.bind(() => log("bound fn")));
Promise.all(done).then(() => {
  log("after all");
  resource.runInAsyncScope(() => log("resource scope"));
  bound();
  als.run("exit-test", () => als.exit(() => log("inside exit")));
});

// Runs one row and prints what its callbacks saw. The process must then end by itself: a resource
// that is still referenced keeps it alive.
import { AsyncLocalStorage } from "node:async_hooks";
import { isRowId, type Observation, Printed, type Report, type Value } from "./rows.ts";
import { routeServer, scenarios, type Context } from "./scenarios.ts";

const WAIT_MS = 8000;
const id = process.argv[2] ?? "";
if (!isRowId(id)) throw new Error(`unknown row: ${id}`);

const storage = new AsyncLocalStorage<string>();
const records: Observation[] = [];
let armed = false;
const see = (site: string, ...values: Value[]) => {
  const record: Observation = [site, storage.getStore() ?? null, ...values];
  records.push(record);
  console.log(Printed.Event + JSON.stringify(record));
};
const count = (site: string) => records.filter(record => record[0] === site).length;

async function until(site: string, wanted = 1): Promise<void> {
  const deadline = Date.now() + WAIT_MS;
  while (count(site) < wanted && Date.now() < deadline) await new Promise(done => setTimeout(done, 5));
}

// Registered before any frame exists; everything after runs with an unrelated ambient store, so a
// callback that kept the turn's frame is distinguishable from one that ran in its resource's.
const early = id === "serve.root-registration" ? routeServer(see) : undefined;
storage.enterWith("unrelated");

const context: Context = {
  storage, early, see, count, until,
  mark: marker => console.log(marker),
  arm: value => { armed = value; },
};
let error: string | null = null;
let settled = 0;
process.once("exit", () => console.log(Printed.Report + JSON.stringify({ settled, armed, error } satisfies Report)));
try {
  await scenarios[id](context);
} catch (caught) {
  error = caught instanceof Error ? caught.stack ?? caught.message : String(caught);
  process.exitCode = 1;
}
settled = records.length;

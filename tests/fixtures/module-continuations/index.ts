import { dependencyMain } from "./tla/metadata.mts";
function nested(): boolean { return import.meta.main; }
console.log("direct metadata main", import.meta.main, !import.meta.main, nested(), dependencyMain());
import { answer, events } from "./tla/awaited.mts";
import * as sync from "./tla/sync.mts";
console.log("imported TLA", answer, events.join(","));
sync.increment();
console.log("live", sync.count, (await import("./tla/sync.mts")) === sync);
let first: unknown;
try { await import("./tla/rejected.mts"); } catch (error) { first = error; }
try { await import("./tla/rejected.mts"); } catch (error) { console.log("rejection identity", first === error); }
console.log("metadata", import.meta.url.endsWith("/index.ts"),
  import.meta.resolve("./tla/sync.mts").endsWith("/sync.mts"), import.meta === import.meta);
const cases: [string, unknown][] = [
  ["null", null], ["undefined", undefined], ["false", false],
  ["zero", 0], ["text", "nonempty text"], ["empty", ""],
];
for (const [name, expected] of cases) {
  const namespace = await import(`./tla/primitive-${name}.cts`);
  console.log("synthetic default", name, Object.is(namespace.default, expected));
}
export {};

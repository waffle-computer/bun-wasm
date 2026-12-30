import { afterEach, expect, test } from "bun:test";
import { until, workerPair } from "./fixtures/shared-objects/programs";

const cleanup = new Set<() => void>();
afterEach(() => { for (const close of Array.from(cleanup).toReversed()) close(); cleanup.clear(); });

for (const sender of ["parent", "worker"] as const) test(`a broadcast from the ${sender} reads its value once, and every thread hears the same`, async () => {
  const { parent, child, pump } = workerPair(cleanup), [here, there] = sender === "parent" ? [parent, child] : [child, parent];
  const heard: unknown[] = [];
  function listen(runtime: typeof parent) {
    const channel = new runtime.BroadcastChannel("once");
    cleanup.add(() => channel.close());
    channel.onmessage = event => heard.push(event.data);
    return channel;
  }
  const from = new here.BroadcastChannel("once");
  cleanup.add(() => from.close());
  for (const runtime of [here, here, there]) listen(runtime);
  let reads = 0;
  from.postMessage({ get count() { return ++reads; } });
  await until(() => heard.length === 3, pump);
  expect(heard).toEqual([{ count: 1 }, { count: 1 }, { count: 1 }]);
  expect(new Set(heard).size).toBe(3);
  expect(reads).toBe(1);
});

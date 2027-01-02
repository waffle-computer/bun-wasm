import { expect, test } from "bun:test";
import { activeWorker } from "../src/preview-origin/relay";

class FakeServiceWorker extends EventTarget {
  constructor(public state: ServiceWorkerState) { super(); }
  becomes(state: ServiceWorkerState): void {
    this.state = state;
    this.dispatchEvent(new Event("statechange"));
  }
}
interface Slots { active?: FakeServiceWorker; installing?: FakeServiceWorker }
/** The worker that the relay takes. The registration has only what the relay reads. */
const workerOf = ({ active, installing }: Slots) =>
  activeWorker(Object.assign(new EventTarget(), { active: active ?? null, installing: installing ?? null, waiting: null }) as unknown as ServiceWorkerRegistration) as Promise<unknown>;

// WebKit can leave the state of a worker that already serves at "installing".
test.each(["installing", "installed", "activating", "activated"] as const)("the relay takes an active worker that says it is %s", async state => {
  const active = new FakeServiceWorker(state);
  expect(await workerOf({ active })).toBe(active);
});

test("the relay takes no worker that is redundant", async () => {
  expect(await workerOf({ active: new FakeServiceWorker("redundant") })).toBeNull();
  expect(await workerOf({})).toBeNull();
});

test("the relay waits for a new worker while the old one is active", async () => {
  const installing = new FakeServiceWorker("installing");
  let settled = false;
  const taken = workerOf({ active: new FakeServiceWorker("installing"), installing }).finally(() => { settled = true; });
  await Promise.resolve();
  expect(settled).toBe(false);
  installing.becomes("activated");
  expect(await taken).toBe(installing);
});

test("the relay keeps the old worker when the new one is thrown away, unless it is redundant too", async () => {
  const [first, second] = [new FakeServiceWorker("installing"), new FakeServiceWorker("installing")];
  const active = new FakeServiceWorker("installing");
  const kept = workerOf({ active, installing: first });
  first.becomes("redundant");
  expect(await kept).toBe(active);
  const none = workerOf({ active: new FakeServiceWorker("redundant"), installing: second });
  second.becomes("redundant");
  expect(await none).toBeNull();
});

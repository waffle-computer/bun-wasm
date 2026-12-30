/** What a package can load with the browser's own `import()`, which Bun can't take away: the adapter, and nothing else. */
const SITE = process.env.TEST_SITE!;
const ELSEWHERE = SITE.replace("127.0.0.1", "localhost");
const PRIVATE = "/private.js";
const EMPTY_WASM = Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0);

interface Loaded { readonly default: unknown }
/** Bun prepares code that a program gives to `eval`, but it can't see this one. */
// oxlint-disable-next-line no-eval -- What a package can do with it is the question here.
const generated = <T>(code: string): T => Reflect.apply(eval, undefined, [code]) as T;
const load = generated<(address: string, options?: ImportCallOptions) => Promise<Loaded>>("(address, options) => import(address, options)");
const ask = generated<(address: string) => Promise<string>>(`address => new Promise((resolve, reject) => {
  const request = new XMLHttpRequest();
  request.onload = () => resolve(request.responseText);
  request.onerror = () => reject(new Error("no answer"));
  request.open("GET", address);
  request.send();
})`);

async function show(what: string, read: () => Promise<unknown>): Promise<void> {
  const answer = await read().then(value => `has ${JSON.stringify(value)}`, () => "is refused");
  console.log(`${what} ${answer}`);
}
const asText = { with: { type: "text" } };
const valueOf = async (address: string, options?: ImportCallOptions): Promise<unknown> => (await load(address, options)).default;

await show("the adapter", async () => typeof await valueOf(`${SITE}/bun-adapter.js`));
await show("a script of the site", () => valueOf(SITE + PRIVATE));
await show("a script of the site, as text,", () => valueOf(SITE + PRIVATE, asText));
await show("a request to the site", () => ask(SITE + PRIVATE));
await show("a script of another site", () => valueOf(ELSEWHERE + PRIVATE));
await show("a script of another site, as text,", () => valueOf(ELSEWHERE + PRIVATE, asText));
await show("a request to another site", () => ask(ELSEWHERE + PRIVATE));
await show("a script in its own address", () => valueOf("data:text/javascript,export default 1"));

await show("import()", async () => (await import("./part.ts")).part);
await show("eval", async () => generated("6 * 7"));
await show("Wasm", async () => (await WebAssembly.instantiate(EMPTY_WASM)).instance instanceof WebAssembly.Instance);
await show("a Worker from a blob:", () => {
  const worker = new Worker(URL.createObjectURL(new Blob(["postMessage('an answer')"], { type: "text/javascript" })));
  const { promise, resolve, reject } = Promise.withResolvers<unknown>();
  worker.onmessage = ({ data }) => resolve(data);
  worker.onerror = reject;
  return promise.finally(() => worker.terminate());
});

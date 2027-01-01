// A program puts classes of its own in the places of the globals, as a DOM for tests does. The members that load
// late go on with the runtime's classes, and take the runtime's own objects.
import { Blob as RuntimeBlob } from "node:buffer";

const { AbortController: RuntimeController, FormData: RuntimeForm, URL: RuntimeURL } = globalThis;
class OwnURL { href: string; constructor(text: string) { this.href = text; } }
class OwnBlob { size = 0; type = ""; }
class OwnSignal extends EventTarget { aborted = false; }
const refuses = (name: string) => class { constructor() { throw new Error(`the program's ${name}`); } };
Object.assign(globalThis, {
  URL: OwnURL, Blob: OwnBlob, AbortSignal: OwnSignal, TextDecoder: refuses("TextDecoder"),
  structuredClone: () => { throw new Error("the program's structuredClone"); },
});
const entriesOf = Object.entries;
Object.entries = () => { throw new Error("the program's Object.entries"); };

const uses: [name: string, use: () => unknown][] = [
  ["util.aborted", async () => {
    const { aborted } = await import("node:util");
    const controller = new RuntimeController();
    const done = aborted(controller.signal, {});
    controller.abort();
    return done;
  }],
  ["util.aborted, a signal of the program", async () => (await import("node:util")).aborted(new OwnSignal() as AbortSignal, {})],
  ["FormData.from", () => (RuntimeForm as unknown as { from(body: unknown): FormData }).from(new RuntimeBlob(["a=1"])).get("a")],
  ["fetch.preconnect", () => fetch.preconnect("http://127.0.0.1:1")],
  ["fetch.preconnect, no URL", () => fetch.preconnect("nowhere")],
  ["createRequire", async () => typeof (await import("node:module")).createRequire(new RuntimeURL(import.meta.url))],
  ["pathToFileURL", () => Bun.pathToFileURL("/a b").href],
  ["performance.mark", () => performance.mark("here", { detail: { a: 1 } }).detail.a],
  ["DatabaseSync", async () => {
    const registry = globalThis.FinalizationRegistry;
    Object.assign(globalThis, { FinalizationRegistry: refuses("FinalizationRegistry") });
    const { DatabaseSync } = await import("node:sqlite");
    const database = new DatabaseSync(new TextEncoder().encode(":memory:"));
    Object.assign(globalThis, { FinalizationRegistry: registry });
    return database.prepare("select 1 as one").get()?.one;
  }],
  ["readableStreamToFormData", async () => (await Bun.readableStreamToFormData(new Response("a=2").body!)).get("a")],
];
for (const [name, use] of uses) {
  try {
    console.log(`${name}:`, await use());
  } catch (error) {
    const { code, message } = error as { code?: string; message: string };
    console.log(`${name}: throws`, code ?? message);
  }
}
Object.entries = entriesOf;

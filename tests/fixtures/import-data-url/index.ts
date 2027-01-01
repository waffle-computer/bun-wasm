/** Modules from `data:` URLs: what they hold, how it is read, what they can import, and what is wrong with a malformed one. */
import { createRequire } from "node:module";
import { Worker as Thread } from "node:worker_threads";
import five, { name } from "data:text/javascript,export default 5; export const name = 'static'";
import settings from 'data:application/json,{"a":1.5}' with { type: "json" };
import words from "data:,plain.%20Words" with { type: "text" };
import table from "data:application/toml,a=1" with { type: "toml" };

const base64 = (code: string) => `data:text/javascript;base64,${btoa(code)}`;
const encoded = (code: string) => `data:text/javascript,${encodeURIComponent(code)}`;
const require = createRequire(import.meta.url);

function show(title: string, value: unknown) {
  console.log(`${title}:`, typeof value === "string" ? value : JSON.stringify(value));
}

async function fails(title: string, run: () => unknown) {
  try {
    show(title, await run());
  } catch (error) {
    const { message, code } = error as Error & { code?: string };
    show(title, [message.split("\n")[0].replaceAll(import.meta.path, "index.ts"), code]);
  }
}

show("static", [five, name, settings, words, table]);

show("percent", (await import(encoded("export default '100%?#é'"))).default);
show("as it is", (await import("data:text/javascript,export default '%zz?b#c'")).default);
show("base64", (await import(base64("export default 'a.b/c'"))).default);
show("padding", (await import("data:text/javascript;charset=utf-8;base64,ZXhwb3J0IGRlZmF1bHQgMQ%3D%3D")).default);
show("empty", await import("data:,"));
show("CommonJS", (await import(base64("exports.a = 1; exports.name = __filename.slice(0, 20)"))).default);
show("types", (await import(base64("const a: number = 2; export default <T,>(b: T) => [a, b]"))).default(3));
show("one module", (await import(base64("export default {}"))) === (await import(base64("export default {}"))));
show("await", (await import(base64("export default await Promise.resolve('waited')"))).default);

// The text after the last dot is what Bun takes for the extension, so this one isn't run.
const dotted = "data:text/javascript,globalThis.ran = true; console.log('from data')";
show("with a dot", [(await import(dotted)).default === dotted, "ran" in globalThis]);
show("read as JavaScript", Object.keys(await import("data:text/javascript,export const a = 1.5; a.toFixed()", { with: { type: "js" } })));
show("JSON", (await import('data:application/json,{"b":[1.5]}', { with: { type: "json" } })).b);
show("text", (await import("data:text/javascript,1.5", { with: { type: "text" } })).default);
show("YAML", (await import("data:,a: [1, 2]", { with: { type: "yaml" } })).a);

show("imports", (await import(base64(`
  import { near } from "./near.ts";
  import { sep } from "node:path";
  import { basename } from "path";
  import deep from "data:text/javascript,export default 'another address'";
  export default [near, sep, basename("/a/b"), deep, typeof require("fs").readFileSync];
`))).default);
show("meta", (await import(base64("export default [import.meta.url.slice(0, 35), import.meta.dir, import.meta.main]"))).default);

// Longer than the URL that a browser loads.
const large = base64(`/* ${"x".repeat(3 * 1024 * 1024)} */ export default "loaded"`);
show("large", (await import(large)).default);
show("large, static", (await import(base64(`export { default } from "${large}"`))).default);

show("require", require("data:text/javascript,module.exports = { a: 1 }"));
show("require a module", { ...require("data:text/javascript,export const b = 2; export default 3") });
show("require with a dot", [Object.keys(require("data:text/javascript,globalThis.ranToo = 1.5")), "ranToo" in globalThis]);
show("resolve", [import.meta.resolve("data:,1"), require.resolve("data:,2"), Bun.resolveSync("data:,3", "/")]);

await fails("no comma", () => import("data:text/javascript"));
await fails("no comma in require", () => require("data:text/javascript"));
await fails("bad base64", () => import("data:text/javascript;base64,@@"));
await fails("no padding", () => import("data:text/javascript;base64,MQ"));
await fails("syntax", () => import("data:text/javascript,((("));
await fails("JSON as code", () => import('data:application/json,{"a":1}'));
show("bad JSON", await import("data:application/json,{a", { with: { type: "json" } }).catch(error => error.name));
await fails("throws", () => import("data:text/javascript,throw new Error('thrown')"));
show("other case", await import("DATA:text").catch(error => error.code));

async function thread(url: string) {
  const worker = new Thread(new URL(url));
  const said: unknown[] = [];
  worker.on("message", message => said.push(message)).on("error", error => said.push(error.message));
  const code = await new Promise(resolve => worker.on("exit", resolve));
  return said.concat([code]);
}
const post = (text: string) => `require("worker_threads").parentPort.postMessage(${text})`;
show("thread", await thread(`data:text/javascript,${post("'a?b#c'+1.5")}`));
show("thread of base64", await thread(base64(post("process.argv[1].slice(0, 20)"))));
show("thread without a comma", await thread("data:text/javascript"));
show("thread of bad base64", await thread("data:text/javascript;base64,@@"));

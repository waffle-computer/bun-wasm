import assert from "node:assert/strict";
import { join } from "node:path";
import type { Page } from "playwright";
import type { RootPreviews } from "../../../web/src/preview-origin/root-previews.ts";
import { navigateTestPage } from "../../../web/tests/navigate-test-page.ts";
import { DOCKED, LINKED, Previewed } from "./previewed.ts";
import { HOME, type Tab, type Visit } from "./visit.ts";

interface Echo { readonly cookie: string; readonly host: string; readonly origin: string | null }

/** Runs in the previewed page. */
const echo = async (method: string): Promise<Echo> => (await fetch("/api/request", { method })).json();
const asked = async (path: string): Promise<string[]> => (await fetch(path)).json();
const cookies = (text: string): string[] => text.split("; ").toSorted();

async function writeServer(tab: Tab, name: string): Promise<void> {
  const own = (file: string) => Bun.file(join(import.meta.dir, "servers", file)).text();
  await tab.write(`${HOME}/probe.js`, await own("probe.js"));
  await tab.write(`${HOME}/${name}`, await own(name));
}
/** Opens the file in the editor and runs it with the button. */
async function runServer(tab: Tab, name: string): Promise<void> {
  await writeServer(tab, name);
  await tab.page.locator(`#tabs [title="${HOME}/${name}"]`).click();
  await tab.run.click();
}
export const linkOf = (tab: Tab, port: number): Promise<string> =>
  tab.page.evaluate(at => Reflect.get(globalThis.playground!, "previews").linkUrl(at) as string, port);
export async function openLink(visit: Visit, link: string): Promise<Previewed> {
  const page = await visit.context.newPage();
  await navigateTestPage(page, link);
  return new Previewed(page, LINKED);
}

/** Runs in the previewed page, and answers with the first message of the app's own worker. */
const workerSays = (type: WorkerType): Promise<string> => new Promise((done, fail) => {
  const worker = new Worker("/worker.js", { type });
  worker.onmessage = ({ data }) => { done(data); worker.terminate(); };
  worker.onerror = () => fail(new Error(`the ${type} worker never started`));
});

/** Does what a browser does with a worker that had no request for a while. Only Chromium has a call for it. */
async function stopWorkers({ page }: Tab, port: number): Promise<void> {
  if (page.context().browser()?.browserType().name() !== "chromium")
    return page.evaluate(at => (globalThis.playground as unknown as { previews: RootPreviews }).previews.dropAttachment(at), port);
  const browser = await page.context().newCDPSession(page);
  await browser.send("ServiceWorker.enable");
  await browser.send("ServiceWorker.stopAllWorkers");
  await browser.detach();
}

/** How a new frame at `url` settles, while one frame beside it has no address and another one never gets an answer. */
function settling(page: Page, url: string, never: string) {
  return page.evaluate(([target, waiting]) => {
    const { previews } = globalThis.playground as unknown as { previews: RootPreviews };
    const { promise, resolve } = Promise.withResolvers<string>();
    const wrong: string[] = [];
    const watched = (settled: (how: string) => void, src?: string) => {
      const frame = document.createElement("iframe");
      frame.hidden = true;
      const stop = previews.watchFrame(frame, { loaded: href => settled(`loaded ${href}`), failed: () => settled("failed") });
      document.body.append(frame);
      if (src) frame.src = src;
      return () => { stop(); frame.remove(); };
    };
    const ends = [watched(how => wrong.push(how)), watched(how => wrong.push(how), waiting), watched(resolve, target)];
    return promise.then(how => ({ how, wrong })).finally(() => { for (const end of ends) end(); });
  }, [url, never] as const);
}

/** Runs in the page of the playground. */
function watchedFrame(src: string) {
  const { previews } = globalThis.playground as unknown as { previews: RootPreviews };
  const first = Promise.withResolvers<void>();
  const seen: string[] = [];
  const settle = (how: string) => { seen.push(how); first.resolve(); };
  const frame = document.createElement("iframe");
  frame.hidden = true;
  previews.watchFrame(frame, { loaded: href => settle(`loaded ${href}`), failed: () => settle("failed") });
  document.body.append(frame);
  frame.src = src;
  return { frame, seen, first: first.promise };
}

/**
 * A popup starts navigating before Playwright gives us its Page. Apply the WebKit workaround
 * from navigateTestPage to the wrapper on this case's context before the first click.
 */
async function routeWebKitPopups({ context }: Visit, isWrapper: (url: URL) => boolean): Promise<string[] | undefined> {
  if (context.browser()?.browserType().name() !== "webkit") return;
  const requests: string[] = [];
  await context.route(isWrapper, route => {
    requests.push(route.request().url());
    return route.fallback();
  });
  return requests;
}

export const previewCases: Readonly<Record<string, (visit: Visit) => Promise<void>>> = {
  async "gives an app its whole origin, with cookies of its own"(visit) {
    const tab = await visit.open();
    await writeServer(tab, "app.ts");
    await tab.type("bun app.ts\n");
    await tab.shows("[preview] localhost:3000");
    await tab.shows("[preview] localhost:3001");
    const one = await openLink(visit, await linkOf(tab, 3000));
    await one.shows("h1", "/");
    await one.shows("#asset", "asset arrived");
    await one.shows("#name", "one");
    await one.tells(() => document.querySelector("img")!.naturalWidth, undefined, width => width === 8);

    const origin = await one.tells(() => location.origin);
    const first = await one.tells(echo, "GET");
    assert.deepEqual(cookies(first.cookie), ["sid=secret-one", "theme=dark-one"]);
    assert.equal(first.host, new URL(origin).host);
    assert.equal(await one.tells(() => document.cookie), "theme=dark-one");
    assert.equal((await one.tells(echo, "POST")).origin, origin);
    // What a script writes goes with the very next request.
    const written = await one.tells(async () => {
      document.cookie = "client=日本; Path=/";
      return ((await (await fetch("/api/request")).json()) as Echo).cookie;
    });
    assert.deepEqual(cookies(written), [Buffer.from("client=日本").toString("latin1"), "sid=secret-one", "theme=dark-one"]);
    assert.deepEqual(cookies(await one.tells(() => document.cookie)), ["client=日本", "theme=dark-one"]);

    const answer = await one.tells(() => new Promise<string>((done, fail) => {
      const socket = new WebSocket("/ws");
      socket.onopen = () => socket.send("hello");
      socket.onmessage = ({ data }) => { done(data); socket.close(); };
      socket.onerror = () => fail(new Error("the socket failed"));
    }));
    assert.equal(answer, "echo: hello");

    const two = await openLink(visit, await linkOf(tab, 3001));
    await two.shows("#name", "two");
    assert.deepEqual(cookies((await two.tells(echo, "GET")).cookie), ["sid=secret-two", "theme=dark-two"]);
    // Neither the page of the playground nor the browser has any of these cookies.
    assert.equal(await tab.page.evaluate(() => document.cookie), "");
    assert.deepEqual((await visit.context.cookies()).map(({ name }) => name).filter(name => /^(?:sid|theme|client)$/.test(name)), []);
  },

  /** The page is isolated, so the browser demands a policy that the app's server does not send. */
  async "starts an app's own workers"(visit) {
    const tab = await visit.open();
    await writeServer(tab, "app.ts");
    await tab.type("bun app.ts\n");
    await tab.shows("[preview] localhost:3000");
    const preview = await openLink(visit, await linkOf(tab, 3000));
    await preview.shows("#name", "one");
    for (const type of ["classic", "module"] as const) assert.equal(await preview.tells(workerSays, type), "worker arrived", type);
  },

  async "comes back to the place that an app went to"(visit) {
    const tab = await visit.open();
    await writeServer(tab, "app.ts");
    await tab.type("bun app.ts\n");
    await tab.shows("[preview] localhost:3000");
    const preview = await openLink(visit, await linkOf(tab, 3000));
    await preview.shows("#name", "one");
    await preview.tells(() => {
      history.pushState({}, "", "/dashboard");
      setTimeout(() => location.reload());
      return true;
    });
    await preview.shows("h1", "/dashboard");
    // The address of the tab goes along, so its reload comes back there too.
    await preview.page.waitForFunction(() => new URL(new URLSearchParams(location.search).get("url")!).pathname === "/dashboard");
    await preview.reload();
    await preview.shows("h1", "/dashboard");
    assert.equal((await preview.tells(asked, "/api/asked")).filter(line => line === "one /dashboard").length, 2);
  },

  async "goes on after the browser has stopped a preview's worker"(visit) {
    const tab = await visit.open();
    await writeServer(tab, "app.ts");
    await tab.type("bun app.ts\n");
    await tab.shows("[preview] localhost:3000");
    const link = await linkOf(tab, 3000);
    const [first, second] = [await openLink(visit, link), await openLink(visit, link)];
    await second.shows("#name", "one");
    await first.shows("#name", "one");
    await first.tells(() => new Promise<boolean>((done, fail) => {
      const socket = new WebSocket("/ws");
      Object.assign(globalThis, { socket });
      socket.onopen = () => done(true);
      socket.onerror = () => fail(new Error("the socket failed"));
    }));
    await stopWorkers(tab, 3000);
    await second.reload();
    await second.shows("#name", "one");
    // The socket goes past the worker, so it is still the same.
    const answer = await first.tells(() => new Promise<string>(done => {
      const { socket } = globalThis as unknown as { socket: WebSocket };
      socket.onmessage = ({ data }) => done(data);
      socket.send("still here");
    }));
    assert.equal(answer, "echo: still here");
  },

  async "keeps a page while `bun --watch` starts its server again"(visit) {
    const tab = await visit.open();
    const edit = (word: string) => tab.write(`${HOME}/word.ts`, `export const word = ${JSON.stringify(word)};\n`);
    await tab.write(`${HOME}/word.ts`, await Bun.file(join(import.meta.dir, "servers/word.ts")).text());
    await writeServer(tab, "watched.ts");
    await tab.type("bun --watch watched.ts\n");
    await tab.shows("[preview] localhost:3000");
    const preview = await openLink(visit, await linkOf(tab, 3000));
    await preview.shows("h1", "first");
    for (const word of ["second", "third"]) {
      await edit(word);
      // The page is still the one of the first server, and its requests reach the new one.
      await preview.tells(async () => (await fetch("/word")).text(), undefined, answer => answer === word);
      await preview.shows("h1", "first");
    }
    await preview.reload();
    await preview.shows("h1", "third");
  },

  async "opens an app's new tabs"(visit) {
    const tab = await visit.open();
    await writeServer(tab, "app.ts");
    await tab.type("bun app.ts\n");
    await tab.shows("[preview] localhost:3000");
    const preview = await openLink(visit, await linkOf(tab, 3000));
    await preview.shows("#name", "one");
    const wrapper = new URL(preview.page.url());
    const isWrapper = (url: URL) => url.origin === wrapper.origin && url.pathname === wrapper.pathname;
    const requests = await routeWebKitPopups(visit, isWrapper);
    for (const from of ["link", "open", "window"]) {
      const [page] = await Promise.all([visit.context.waitForEvent("page"), preview.click(`#${from}`)]);
      await page.waitForURL(isWrapper);
      if (requests) assert.deepEqual(requests.splice(0), [page.url()], "one wrapper request per click");
      const opened = new Previewed(page, LINKED);
      await opened.shows("h1", "/report");
      assert.match(await opened.tells(() => location.search), new RegExp(`from=${from}$`));
      assert.equal(new URL(page.url()).origin, new URL(visit.url).origin);
      assert.equal(await page.evaluate(() => window.opener), null);
      await page.close();
    }
    assert.equal(await preview.tells(() => document.querySelector("#link")!.getAttribute("href")), "/report?from=link");
  },

  async "refuses a tab that goes to a preview's own address"(visit) {
    const tab = await visit.open();
    await writeServer(tab, "app.ts");
    await tab.type("bun app.ts\n");
    await tab.shows("[preview] localhost:3000");
    const preview = await openLink(visit, await linkOf(tab, 3000));
    await preview.shows("#name", "one");
    const direct = await visit.context.newPage();
    const answer = await navigateTestPage(direct, `${await preview.tells(() => location.origin)}/direct`);
    await direct.getByText("only works inside its IDE tab").waitFor();
    assert.equal(answer?.status(), 403);
    assert.ok(!(await preview.tells(asked, "/api/asked")).includes("one /direct"));
  },

  async "shows documents that say nothing about themselves"(visit) {
    const tab = await visit.open();
    await runServer(tab, "silent.ts");
    await tab.page.locator('.preview-dock[data-frame="loaded"]').waitFor();
    const preview = new Previewed(tab.page, DOCKED);
    // The page's script ran under both policies of its page, so the page has its cookies.
    assert.equal(await preview.tells(() => document.cookie), "theme=silent");
    const origin = await preview.tells(() => location.origin);
    for (const [path, last] of [["/plain", "/plain"], ["/locked", "/locked"], ["/moved", "/plain"], ["/sandboxed", "/sandboxed"]] as const) {
      const before = (await preview.tells(asked, "/asked")).length;
      assert.deepEqual(await settling(tab.page, origin + path, `${origin}/never`), { how: "loaded null", wrong: [] }, path);
      const since = (await preview.tells(asked, "/asked")).slice(before);
      assert.ok(since.includes(path) && since.includes(last), `${path}: ${since.join(" ")}`);
    }
  },

  async "shows where a frame goes while it still waits for its first page"(visit) {
    const tab = await visit.open();
    await runServer(tab, "silent.ts");
    const preview = new Previewed(tab.page, DOCKED);
    const origin = await preview.tells(() => location.origin);
    const settled = await tab.page.evaluateHandle(watchedFrame, `${origin}/detour`);
    // The redirect of the first address is followed, and never answered.
    await preview.tells(asked, "/asked", paths => paths.includes("/never"));
    assert.deepEqual(await settled.evaluate(({ seen }) => seen), []);
    const how = await settled.evaluate(async ({ frame, seen, first }, target) => {
      frame.src = target;
      await first;
      frame.remove();
      return seen;
    }, `${origin}/plain`);
    assert.deepEqual(how, ["loaded null"]);
  },

  /** At a public name the browser itself takes such a source for the page's own `https`. */
  async "gives a page its cookies when its scripts come from an http address"(visit) {
    const tab = await visit.open();
    await runServer(tab, "http-source.ts");
    const preview = new Previewed(tab.page, DOCKED);
    assert.equal(await preview.tells(() => document.cookie), "theme=source");
    assert.match(await preview.tells(() => document.querySelector("#policy")!.textContent!), /^script-src http:/);
  },

  async "says that a server hangs up"(visit) {
    const tab = await visit.open();
    await runServer(tab, "hang-up.ts");
    await tab.page.locator('.preview-dock[data-frame="failed"]').waitFor();
    assert.equal(await tab.page.locator(".preview-dock .spinner").count(), 0);
    await tab.page.locator(".preview-dock .preview-failed").waitFor();
  },
};

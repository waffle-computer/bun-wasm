/** One visitor of the sandbox with a browser profile of their own, and the tabs that they open. */
import type { BrowserContext, Frame, FrameLocator, Locator, Page } from "playwright";
import type { Runtime } from "waffle";
import type { Sandbox } from "../../../sandbox/src/sandbox.ts";
import { terminalText, withQuery } from "../visitors.ts";

declare global {
  /** What the page gives to its console. */
  var sandbox: { readonly fs: Runtime["filesystem"]; readonly page: Sandbox; readonly term: NonNullable<Sandbox["term"]> } | undefined;
}

/** Longer than an install and a first page take, so that only a hang meets it. */
const WAIT_MS = 300_000;
const SHOWN_LINES = 40;
/** What of a project another one can't use. */
const SOURCES = ["index.html", "src", "bun.lock", "package.json"];

export interface Answer { readonly status: number; readonly header: string | null; readonly text: string }

export class Tab {
  readonly status: Locator;
  readonly app: FrameLocator;
  readonly heading: Locator;
  readonly problems: string[] = [];

  constructor(readonly page: Page) {
    page.setDefaultTimeout(WAIT_MS);
    page.on("pageerror", ({ message }) => this.problems.push(message));
    page.on("dialog", dialog => void dialog.accept());
    this.status = page.locator("#status");
    this.app = page.frameLocator("#preview");
    this.heading = this.app.locator("h1");
  }

  /** The dev server runs, and the frame shows its page. */
  async ready(): Promise<this> {
    await this.page.locator('#status[data-kind="ok"], #status[data-kind="error"]').waitFor();
    const text = await this.status.innerText();
    if (!text.startsWith("dev server ready")) throw new Error(`The dev server is not ready: ${text}`);
    return this;
  }
  /** Changes the text of the open file, as typing it would. */
  async edit(from: string, to: string): Promise<void> {
    await this.page.evaluate(([old, text]) => {
      const { view } = globalThis.sandbox!.page.editor!;
      const at = view.state.doc.toString().indexOf(old);
      if (at < 0) throw new Error(`The open file has no ${old}`);
      view.dispatch({ changes: { from: at, to: at + old.length, insert: text } });
    }, [from, to] as const);
  }
  /** Runs `bun install` and `bun run dev` again. */
  async restart(): Promise<void> {
    await this.page.locator("#restart:enabled").click();
    await this.page.locator('#server-dot[data-state="starting"]').waitFor();
    await this.ready();
  }
  /** Puts other files in the place of a project's own. Its packages stay until the next install. */
  async replace(folder: string, files: Readonly<Record<string, string>>): Promise<void> {
    await this.page.evaluate(async ({ folder, files, old }) => {
      const { fs } = globalThis.sandbox!;
      for (const name of old) await fs.remove(`${folder}/${name}`);
      for (const [name, text] of Object.entries(files)) {
        const path = `${folder}/${name}`;
        await fs.mkdirp(path.slice(0, path.lastIndexOf("/")));
        await fs.writeFile(path, text);
      }
    }, { folder, files, old: SOURCES });
  }
  write(path: string, text: string): Promise<void> { return this.page.evaluate(([at, content]) => globalThis.sandbox!.fs.writeFile(at, content), [path, text] as const); }
  open(file: string): Promise<void> { return this.page.evaluate(name => globalThis.sandbox!.page.open(name), file); }
  private async frame(): Promise<Frame> {
    const frame = await (await this.page.locator("#preview").elementHandle())?.contentFrame();
    if (!frame) throw new Error("The preview shows no page");
    return frame;
  }
  /** Opens another page of the app in the frame. */
  async go(path: string): Promise<void> {
    const frame = await this.frame();
    await frame.goto(new URL(path, frame.url()).href, { waitUntil: "load" });
  }
  /** What the app's own page gets for a request. With a body it is a POST. */
  async fetch(path: string, headers: Readonly<Record<string, string>> = {}, body?: string): Promise<Answer> {
    return (await this.frame()).evaluate(async ({ path, headers, body }) => {
      const answer = await fetch(path, { method: body === undefined ? "GET" : "POST", headers, body });
      return { status: answer.status, header: answer.headers.get("x-middleware"), text: await answer.text() };
    }, { path, headers, body });
  }
  read(path: string): Promise<string | undefined> { return this.page.evaluate(at => globalThis.sandbox!.fs.readText(at), path); }
  has(path: string): Promise<boolean> { return this.page.evaluate(async at => await globalThis.sandbox!.fs.lookup(at) !== undefined, path); }
  screen(): Promise<string> { return terminalText(this.page, "sandbox"); }
}

export class Visit {
  readonly tabs: Tab[] = [];
  constructor(readonly context: BrowserContext, readonly url: string) {}

  /** A new tab at the sandbox, before it has started. */
  async tab(template = "hono"): Promise<Tab> {
    const tab = new Tab(await this.context.newPage());
    this.tabs.push(tab);
    await tab.page.goto(withQuery(this.url, `template=${template}`));
    return tab;
  }
  async open(template?: string): Promise<Tab> { return (await this.tab(template)).ready(); }

  /** What each tab shows, for a case that failed. */
  async report(): Promise<string> {
    const texts = this.tabs.filter(({ page }) => !page.isClosed()).map(async tab => {
      const status = await tab.status.innerText({ timeout: 1000 }).catch(String);
      const screen = await tab.screen().catch(String);
      return [`--- ${status}`].concat(tab.problems, screen.split("\n").slice(-SHOWN_LINES)).join("\n");
    });
    return (await Promise.all(texts)).join("\n");
  }
}

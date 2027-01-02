/** One visitor of the sandbox with a browser profile of their own, and the tabs that they open. */
import type { BrowserContext, FrameLocator, Locator, Page } from "playwright";
import type { Runtime } from "waffle";
import type { Sandbox } from "../../../sandbox/src/sandbox.ts";
import { navigateTestPage } from "../../../web/tests/navigate-test-page.ts";
import { terminalText, withQuery } from "../visitors.ts";

declare global {
  /** What the page gives to its console. */
  var sandbox: { readonly fs: Runtime["filesystem"]; readonly page: Sandbox; readonly term: NonNullable<Sandbox["term"]> } | undefined;
}

/** Longer than an install and a first page take, so that only a hang meets it. */
const WAIT_MS = 300_000;
const SHOWN_LINES = 40;
/** WebKit's driver calls it an error of the page when a server doesn't let the page read its answer. The program hears of that itself. */
const REFUSED = /due to access control checks\.$/;

export class Tab {
  readonly status: Locator;
  readonly app: FrameLocator;
  readonly heading: Locator;
  readonly problems: string[] = [];

  constructor(readonly page: Page) {
    page.setDefaultTimeout(WAIT_MS);
    page.on("pageerror", ({ message }) => { if (!REFUSED.test(message)) this.problems.push(message); });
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
  /**
   * Presses a button that starts the dev server again, and waits until it is ready. A start can take less than half a
   * second, and a locator looks no more often than that. So this looks at every frame, from before the press.
   */
  async startsAgain(button: string): Promise<void> {
    const starting = this.page.waitForFunction(() => document.querySelector<HTMLElement>("#server-dot")?.dataset.state === "starting", undefined, { polling: "raf" });
    await Promise.all([starting, this.page.locator(button).click()]);
    await this.ready();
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
    await navigateTestPage(tab.page, withQuery(this.url, `template=${template}`));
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

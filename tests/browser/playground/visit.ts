/** One visitor with a browser profile of their own, and the tabs that they open. */
import type { BrowserContext, Locator, Page } from "playwright";
import type { Playground } from "../../../web/src/playground/playground.ts";
import type { Shell } from "../../../web/src/playground/shell.ts";
import { terminalText, withQuery } from "../visitors.ts";
import { DOCKED, Previewed } from "./previewed.ts";

/** What the page gives to its console. */
interface PageHandle {
  readonly fs: { readText(path: string): Promise<string | undefined>; writeFile(path: string, text: string): Promise<unknown> };
  readonly shell: Shell;
  readonly term: NonNullable<Playground["term"]>;
  readonly editor: NonNullable<Playground["editor"]>;
}
declare global {
  var playground: PageHandle | undefined;
}

/** The folder of the examples. */
export const HOME = "/home/user";
/** Longer than anything here takes, so that only a hang meets it. */
const WAIT_MS = 60_000;
const SHOWN_LINES = 40;
/** What a terminal sends for a key. */
const KEYS: Readonly<Record<string, string>> = {
  "\t": "Tab", "\r": "Enter", "\x1b": "Escape", "\x03": "Control+c", "\x04": "Control+d", "\x15": "Control+u", "\x7f": "Backspace", "\x1b[1;5D": "Control+ArrowLeft",
  "\x1b[A": "ArrowUp", "\x1b[B": "ArrowDown", "\x1b[C": "ArrowRight", "\x1b[D": "ArrowLeft", "\x1b[H": "Home",
};
// eslint-disable-next-line no-control-regex
const PIECES = /\x1b\[[\d;]*[A-Z]|[\t\r\x03\x04\x15\x1b\x7f]|[^\t\r\x03\x04\x15\x1b\x7f]+/g;

export class Tab {
  readonly run: Locator;
  readonly status: Locator;
  readonly preview: Locator;
  readonly previewPage: Previewed;
  readonly problems: string[] = [];

  constructor(readonly page: Page) {
    page.setDefaultTimeout(WAIT_MS);
    page.on("pageerror", ({ message }) => this.problems.push(message));
    this.run = page.locator("#run");
    this.status = page.locator("#status");
    this.preview = page.locator(".preview-dock");
    this.previewPage = new Previewed(page, DOCKED);
  }

  async ready(): Promise<this> {
    await this.page.locator('#status[data-kind="ok"], #status[data-kind="error"]').waitFor();
    const text = await this.status.innerText();
    if (!text.startsWith("Bun ready")) throw new Error(`The playground did not start: ${text}`);
    return this;
  }
  demo(id: string): Promise<void> { return this.page.locator(`[data-demo="${id}"]`).click(); }
  /** Resolves when the button offers to run something, to stop it, or to load the page again. */
  offers(what: "run" | "stop" | "reload"): Promise<void> { return this.page.locator(`#run[data-state="${what}"]:enabled`).waitFor(); }

  /** Runs a line in the shell and answers its exit status. */
  submit(line: string): Promise<number> { return this.page.evaluate(text => globalThis.playground!.shell.submit(text), line); }
  /** Takes what a terminal sends. Firefox types no control characters, so those are the keys that they come from. */
  async type(text: string): Promise<void> {
    await this.page.locator("#terminal textarea").focus();
    for (const [piece] of text.matchAll(PIECES)) {
      const key = KEYS[piece];
      if (key === undefined) await this.enter(piece);
      else await this.page.keyboard.press(key);
    }
  }
  /**
   * Firefox gets `日` as from an input method, and xterm.js reads that in a timer. A key that is there before the timer
   * loses it, which no hand is fast enough for.
   */
  private async enter(text: string): Promise<void> {
    await this.page.keyboard.type(text);
    await this.page.evaluate(() => new Promise<void>(done => { setTimeout(done, 0); }));
  }
  screen(): Promise<string> { return terminalText(this.page, "playground"); }
  async shows(text: string, waitMs = WAIT_MS): Promise<void> {
    const deadline = performance.now() + waitMs;
    while (!(await this.screen()).includes(text)) {
      if (performance.now() > deadline) throw new Error(`The terminal never shows ${JSON.stringify(text)}`);
      await this.page.waitForTimeout(100);
    }
  }
  /** Resolves when the editor offers the file. */
  async lists(path: string): Promise<void> { await this.page.waitForFunction(at => globalThis.playground!.editor.files.includes(at), path); }
  read(path: string): Promise<string | undefined> { return this.page.evaluate(at => globalThis.playground!.fs.readText(at), path); }
  async write(path: string, text: string): Promise<void> {
    await this.page.evaluate(async ([at, bytes]) => void await globalThis.playground!.fs.writeFile(at, bytes), [path, text] as const);
  }
}

export class Visit {
  readonly tabs: Tab[] = [];
  constructor(readonly context: BrowserContext, readonly url: string) {}

  /** A new tab at the playground, before it has started. */
  async tab(query = ""): Promise<Tab> {
    const tab = new Tab(await this.context.newPage());
    this.tabs.push(tab);
    await tab.page.goto(withQuery(this.url, query));
    return tab;
  }
  async open(query = ""): Promise<Tab> { return (await this.tab(query)).ready(); }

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

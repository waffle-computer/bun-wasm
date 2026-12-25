/** One visitor with a browser profile of their own, and the tabs that they open. */
import type { BrowserContext, FrameLocator, Locator, Page } from "playwright";
import type { Playground } from "../../../web/src/playground/playground.ts";
import type { Shell } from "../../../web/src/playground/shell.ts";

/** What the page gives to its console. */
interface PageHandle {
  readonly fs: { readText(path: string): Promise<string | null>; writeFile(path: string, text: string): Promise<unknown> };
  readonly shell: Shell;
  readonly term: NonNullable<Playground["term"]>;
}
declare global {
  var playground: PageHandle | undefined;
}

/** Longer than anything here takes, so that only a hang meets it. */
const WAIT_MS = 60_000;
const SHOWN_LINES = 40;

export class Tab {
  readonly run: Locator;
  readonly status: Locator;
  readonly preview: Locator;
  readonly previewPage: FrameLocator;
  readonly problems: string[] = [];

  constructor(readonly page: Page) {
    page.setDefaultTimeout(WAIT_MS);
    page.on("pageerror", ({ message }) => this.problems.push(message));
    this.run = page.locator("#run");
    this.status = page.locator("#status");
    this.preview = page.locator(".preview-dock");
    this.previewPage = page.frameLocator(".preview-dock iframe");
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
  async type(text: string): Promise<void> {
    await this.page.locator("#terminal textarea").focus();
    await this.page.keyboard.type(text);
  }
  /** What the terminal shows, with all that has scrolled away. */
  screen(): Promise<string> {
    return this.page.evaluate(async () => {
      const { term } = globalThis.playground!;
      await new Promise<void>(resolve => term.write("", resolve));
      const { active } = term.buffer;
      const rows = Array.from({ length: active.length }, (_, y) => active.getLine(y)!);
      return rows.reduce((text, row) => `${text}${row.isWrapped ? "" : "\n"}${row.translateToString(true)}`, "").trimEnd();
    });
  }
  async shows(text: string): Promise<void> {
    const deadline = performance.now() + WAIT_MS;
    while (!(await this.screen()).includes(text)) {
      if (performance.now() > deadline) throw new Error(`The terminal never shows ${JSON.stringify(text)}`);
      await this.page.waitForTimeout(100);
    }
  }
  read(path: string): Promise<string | null> { return this.page.evaluate(at => globalThis.playground!.fs.readText(at), path); }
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
    await tab.page.goto(`${this.url}${query}`);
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

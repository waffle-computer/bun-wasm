/** A page that a server of the shell sends, seen from the frame that shows it. */
import { join } from "node:path";
import type { Page } from "playwright";

interface Answer { readonly value?: unknown; readonly error?: string }
/** A document comes and goes while a page loads, so a question that nobody answers is asked again. */
const ANSWER_MS = 3000;
const PAUSE_MS = 100;
const WAIT_MS = 60_000;

/** The frame of the preview above the terminal. */
export const DOCKED = ".preview-dock iframe";
/** The page of a link to a preview has one frame that is seen, and one that works for it. */
export const LINKED = "iframe:not([aria-hidden])";
/** `servers/probe.js` for a page that has no file beside it. No character of it means anything in a template literal. */
export const PROBE = `<script src="data:text/javascript;base64,${Buffer.from(await Bun.file(join(import.meta.dir, "servers/probe.js")).bytes()).toString("base64")}"></script>`;

/** Runs in the page that shows the preview. */
function ask({ selector, code, ms }: { selector: string; code: string; ms: number }): Promise<Answer> {
  const shown = document.querySelector<HTMLIFrameElement>(selector)?.contentWindow;
  const { promise, resolve } = Promise.withResolvers<Answer>();
  const id = Math.random();
  const receive = ({ data, source }: MessageEvent<Answer & { answer?: number } | null>) => {
    if (source === shown && data?.answer === id) resolve(data);
  };
  addEventListener("message", receive);
  const timer = setTimeout(() => resolve({ error: "nobody answered" }), ms);
  shown?.postMessage({ ask: id, code }, "*");
  return promise.finally(() => {
    clearTimeout(timer);
    removeEventListener("message", receive);
  });
}

/**
 * Playwright loses a page of Firefox that is isolated and has a frame of another site: its mouse doesn't reach the frame, and
 * no question about the page gets an answer after it loads again. Firefox itself does both.
 */
const isLostByDriver = (page: Page): boolean => page.context().browser()?.browserType().name() === "firefox";

export class Previewed {
  /** `selector` finds the frame in `page`. The server's page has `servers/probe.js`. */
  constructor(readonly page: Page, private readonly selector: string) {}

  /** Runs `read` in the previewed page, until it answers something that `accept` takes. */
  async tells<T, A = undefined>(read: (argument: A) => T | Promise<T>, argument?: A, accept: (value: T) => boolean = () => true): Promise<T> {
    const code = `(${read.toString()})(${JSON.stringify(argument)})`;
    const deadline = performance.now() + WAIT_MS;
    let last: Answer = {};
    while (performance.now() < deadline) {
      last = await this.page.evaluate(ask, { selector: this.selector, code, ms: ANSWER_MS }).catch(error => ({ error: String(error) }));
      if (last.error === undefined && accept(last.value as T)) return last.value as T;
      await this.page.waitForTimeout(PAUSE_MS);
    }
    throw new Error(`The previewed page never tells what was asked: ${code.slice(0, 200)}\nlast answer: ${JSON.stringify(last)}`);
  }
  /** Waits until the page has this text somewhere. */
  async says(text: string): Promise<void> {
    await this.tells(() => document.body.innerText, undefined, shown => shown.includes(text));
  }
  async shows(selector: string, text: string): Promise<void> {
    await this.tells(query => document.querySelector(query)?.textContent ?? "", selector, shown => shown === text);
  }
  /** Loads the tab again from the address that it has now. */
  async reload(): Promise<void> {
    if (!isLostByDriver(this.page)) return void await this.page.reload();
    const address = await this.page.evaluate(() => location.href);
    await this.page.goto("about:blank");
    await this.page.goto(address);
  }
  /** Clicks an element with the mouse, as a person does. In Firefox the page clicks it. */
  async click(selector: string): Promise<void> {
    if (isLostByDriver(this.page)) {
      await this.tells(query => document.querySelector<HTMLElement>(query)!.click(), selector);
      return;
    }
    await this.page.bringToFront();
    const { x, y } = await this.tells(query => {
      const box = document.querySelector(query)!.getBoundingClientRect();
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    }, selector);
    const frame = await this.page.locator(this.selector).boundingBox();
    if (!frame) throw new Error("The preview is not to be seen");
    await this.moveTo(selector, frame.x + x, frame.y + y);
    await this.page.mouse.click(frame.x + x, frame.y + y);
  }
  /** Chromium gives the mouse to a frame of another site only some time after it shows it. A click before that gets lost. */
  private async moveTo(selector: string, x: number, y: number): Promise<void> {
    const deadline = performance.now() + WAIT_MS;
    while (performance.now() < deadline) {
      // Only a move to another place is told to the page.
      await this.page.mouse.move(x, y - 1);
      await this.page.mouse.move(x, y);
      if (await this.tells(query => document.querySelector(query)!.matches(":hover"), selector)) return;
      await this.page.waitForTimeout(PAUSE_MS);
    }
    throw new Error(`The mouse never gets to ${selector}`);
  }
}

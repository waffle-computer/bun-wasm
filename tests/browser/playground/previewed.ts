/** A page that a server of the shell sends, seen from the frame that shows it. */
import type { Page } from "playwright";

interface Answer { readonly value?: unknown; readonly error?: string }
/** A document comes and goes while a page loads, so a question that nobody answers is asked again. */
const ANSWER_MS = 3000;
const PAUSE_MS = 100;
const WAIT_MS = 60_000;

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
  async shows(selector: string, text: string): Promise<void> {
    await this.tells(query => document.querySelector(query)?.textContent ?? "", selector, shown => shown === text);
  }
  /** Clicks an element with the mouse, as a person does. */
  async click(selector: string): Promise<void> {
    await this.page.bringToFront();
    const { x, y } = await this.tells(query => {
      const box = document.querySelector(query)!.getBoundingClientRect();
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    }, selector);
    const frame = await this.page.locator(this.selector).boundingBox();
    if (!frame) throw new Error("The preview is not to be seen");
    await this.page.mouse.click(frame.x + x, frame.y + y);
  }
}

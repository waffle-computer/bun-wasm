/**
 * Bash prints the working directory and a dollar sign when readline takes over.
 * A server that starts in the background can add the playground's notice after that prompt.
 * Both terminals join soft-wrapped rows and omit trailing whitespace.
 */
export const SHELL_PROMPT = /(?:^|\n)(?:~|~?\/[^\n$]*) \$(?: \[preview\] localhost:\d+ Ctrl-C stops the server)?$/;
export type ScreenText = string | RegExp | { readonly endsWith: string };

function matches(screen: string, text: ScreenText): boolean {
  if (typeof text === "string") return screen.includes(text);
  if (text instanceof RegExp) return text.test(screen);
  return screen.endsWith(text.endsWith);
}

/** Return the very screen that matched. */
export async function waitForScreen(
  read: () => string | Promise<string>, text: ScreenText, waitMs: number, pollMs: number,
): Promise<string> {
  const deadline = performance.now() + waitMs;
  for (;;) {
    const screen = await read();
    if (matches(screen, text)) return screen;
    if (performance.now() > deadline) {
      const expected = text instanceof RegExp ? text.source : JSON.stringify(text);
      throw new Error(`The terminal never shows ${expected}:\n${screen}`);
    }
    await Bun.sleep(pollMs);
  }
}

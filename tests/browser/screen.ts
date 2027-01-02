/** Bash announces the exit status before readline draws the prompt. Only the last line counts. */
export const SHELL_PROMPT = { endsWith: " $" } as const;
export type ScreenText = string | { readonly endsWith: string };

/** Both terminals omit trailing whitespace. Return the very screen that matched. */
export async function waitForScreen(
  read: () => string | Promise<string>, text: ScreenText, waitMs: number, pollMs: number,
): Promise<string> {
  const deadline = performance.now() + waitMs;
  for (;;) {
    const screen = await read();
    if (typeof text === "string" ? screen.includes(text) : screen.endsWith(text.endsWith)) return screen;
    if (performance.now() > deadline) throw new Error(`The terminal never shows ${JSON.stringify(text)}:\n${screen}`);
    await Bun.sleep(pollMs);
  }
}

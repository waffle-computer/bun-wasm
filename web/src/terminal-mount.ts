import type { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";

/** The terminal as both pages show it. */
export function createTerminal(): Terminal {
  return new Terminal({
    cursorBlink: true,
    fontFamily: 'ui-monospace, "SF Mono", Menlo, "Cascadia Mono", Consolas, monospace',
    fontSize: typeof window !== "undefined" && window.matchMedia("(max-width: 800px)").matches ? 13 : 14,
    scrollback: 5000,
    theme: { background: "#14151a", foreground: "#e6e6e6", cursor: "#fbf0df", selectionBackground: "#3a3d4a" },
  });
}

/** Opens a page model's terminal into the element its component rendered, and keeps it fitted. */
export function openTerminal(term: Terminal, fit: FitAddon, node: HTMLElement, signal: AbortSignal): void {
  term.open(node);
  fit.fit();
  const observer = new ResizeObserver(() => fit.fit());
  observer.observe(node);
  signal.addEventListener("abort", () => observer.disconnect());
}

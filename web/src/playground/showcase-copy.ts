// Every visible string of the playground showcase (demo bar, compatibility line,
// docked preview). Copy edits happen here; components only read these values.


export const copy = {
  demoBarLabel: "Run in this tab",
  demoBarAria: "Bun API demos",
  /** Keyed by demo id (see demos.ts). Labels are API names; titles explain them on hover. */
  demos: {
    serve: { label: "Bun.serve", title: "Serve HTTP routes and a bun:sqlite visit counter in a live preview" },
    sqlite: { label: "bun:sqlite", title: "Create a SQLite table in memory, insert rows in a transaction, and query it" },
    test: { label: "bun test", title: "Run bun:test with describe, test.each, mocks, and async assertions" },
    build: { label: "Bun.build", title: "Bundle and minify TSX and TypeScript into dist/ with linked sourcemaps" },
    check: { label: "bun check", title: "Type-check check-demo/src/check.ts with Bun's TypeScript checker; first run downloads bun-tools.wasm once, about 7 MB" },
    shell: { label: "Bun.$", title: "Run shell globs, pipes, argument escaping, .json(), and exit codes" },
    file: { label: "Bun.file", title: "Write and read text and JSON with Bun.write on the persistent browser filesystem" },
  },
  compat: {
    linkText: "Compatibility",
    href: "https://github.com/waffle-computer/bun-wasm/blob/main/docs/compatibility.md",
  },
  projectLabel: "Project",
  projectTitle: "Open a project template in its own workspace",
  examplesOption: "Bun API examples",
  /** The two-page switch after the wordmark, on both the sandbox and the playground. */
  siteNav: {
    aria: "Pages",
    sandbox: "Sandbox",
    sandboxTitle: "Open the browser app sandbox with live preview",
    playground: "Bun APIs",
    playgroundTitle: "Run Bun.serve, bun:sqlite, bun test, Bun.build, bun check, Bun.$, and Bun.file in the playground",
  },
  /** The header's main button: Run when idle, Stop while a command runs. */
  run: {
    run: "▶ Run",
    runTitle: "Save the open file and run it. Ctrl/Cmd-Enter.",
    stop: "■ Stop",
    stopTitle: "Stop the running command. Press again to force it.",
  },
  /** The phone-only switch between the three panes of the examples workspace. */
  panes: {
    aria: "Workspace panes",
    code: "Code",
    preview: "Preview",
    terminal: "Terminal",
    previewLive: "Server running",
  },
  /** Printed once in a second sandbox tab, whose dev server runs (and prints) in another tab. */
  sandboxFollower: "This tab shows another tab's dev server. Its terminal output is in that tab.",
  /** The line the terminal prints when a server's preview is ready. */
  terminal: {
    previewLabel: "preview",
    previewHint: "Ctrl-C stops the server",
  },
  preview: {
    aria: "Server preview",
    frameTitle: "Server preview",
    waiting: "Waiting for the server",
    failed: "Preview failed to load. Try Open above, or Restart if shown.",
    restart: "Restart",
    restartTitle: "Save the file and restart the server",
    open: "Open",
    openTitle: "Open the preview in a new tab",
    close: "Close",
    closeTitle: "Close the preview. The server keeps running.",
  },
} as const;

export type DemoId = keyof typeof copy.demos;

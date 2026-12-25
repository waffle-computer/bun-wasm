import { TypedEventTarget } from "@remix-run/component";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import { type ErrnoCode, Errno, type Runtime, VfsErrnoError, VfsError, VfsErrorCode } from "waffle";
import { joinWorkspace, PresenceRole, type PresenceStartup, type PresenceState, type WorkspacePresence, workspaces } from "waffle/workspaces";
import { HOME, examples } from "../examples";
import { normalize } from "../fs";
import { previewHostEnv, resolvePreviewOriginConfig } from "../preview-origin/protocol";
import { type FrameWatch, RootPreviews } from "../preview-origin/root-previews";
import { errorText } from "../startup";
import { openTerminal } from "../terminal-mount";
import { demo as findDemo, type Demo } from "./demos";
import { Editor } from "./editor";
import { Engine, isEngine, isInThisBuild } from "./engines";
import { installPreviewLinks } from "./preview-links";
import { projectTemplate, type ProjectTemplate } from "./project-templates";
import { followServers, type GuestServer } from "./servers";
import { Shell, ShellState } from "./shell";
import { copy } from "./showcase-copy";
import { startSystem } from "./system";

export type Status = { text: string; kind: "" | "ok" | "error" };
/**
 * A command the playground started: Run's file or a demo's. `argument` is what the echoed command
 * names (a demo runs from ~ by file name, Run by absolute path).
 */
export type Launch = {
  readonly path: string;
  readonly argument: string;
  readonly demo?: Demo;
  /** Its command line has been submitted; Stop no longer just drops it. */
  sent: boolean;
  /** Stop already sent Ctrl-C once; the next Stop kills. */
  interrupted: boolean;
};
type Phase =
  | { readonly kind: "idle" }
  | { readonly kind: "preparing"; readonly cancel: AbortController }
  | { readonly kind: "launched"; readonly launch: Launch };

function newLaunch(path: string, demo?: Demo): Launch {
  return { path, argument: demo ? path.slice(HOME.length + 1) : path, demo, sent: false, interrupted: false };
}

function launchSubcommand(path: string): string {
  return /\.(test|spec)\.[cm]?[jt]sx?$/.test(path) ? "test" : "run";
}

const CHECK_DEMO_DIR = `${HOME}/check-demo`;
const CHECK_DEMO_PATHS = new Set((findDemo("check")?.files ?? []).map(file => `${HOME}/${file}`));

/** Builds the shell command for a playground Run or demo launch. */
export function launchCommand(launch: Pick<Launch, "path" | "argument" | "demo">, examplesWorkspace = true): string {
  if (launch.demo?.command) return launch.demo.command;
  if (examplesWorkspace && CHECK_DEMO_PATHS.has(launch.path)) return `bun check --cwd ${shellWord(CHECK_DEMO_DIR)}`;
  return `bun ${launchSubcommand(launch.path)} ${shellWord(launch.argument)}`;
}

/** Quotes for the shell only when needed, so ordinary file names echo as typed. */
function shellWord(word: string): string {
  return /^[\w./-]+$/.test(word) ? word : `'${word.replace(/'/g, "'\\''")}'`;
}
export type Pane = "code" | "preview" | "terminal";
/** Why Run became Reload. Startup and ownership failures also lock the workspace controls. */
export type Failure = "startup" | "ownership" | "shell";

const encoder = new TextEncoder();
/** A demo click stops the running command first; after this long it is killed. */
const DEMO_INTERRUPT_MS = 3_000;
const DEMO_IDLE_MS = 15_000;
/** The welcome banner wraps at words, at most this wide (narrower on phones). */
const BANNER_COLUMNS = 60;
const SHELL_ENV = { HOME, USER: "user", SHELL: "/usr/bin/bash", PATH: "/usr/bin:/bin", TERM: "xterm-256color", COLORTERM: "truecolor", TMPDIR: "/tmp", LANG: "C.UTF-8" };
export const START_FRESH_BUSY = "This workspace is open in another tab. Close the other tabs, then press Start fresh again.";

const isErrno = (error: unknown, errno: ErrnoCode): boolean => error instanceof VfsErrnoError && error.errno === errno;

/** The playground page: one Waffle runtime with Bun, the ~ workspace, and a shell. */
export class Playground extends TypedEventTarget<{ change: Event }> {
  readonly tabId = crypto.randomUUID();
  readonly engine: Engine;
  readonly template: ProjectTemplate | undefined;
  /** The demo the visitor last started; `?demo=<id>` starts one when the page is ready. */
  activeDemo: Demo | undefined;
  /**
   * A server started in the examples workspace, shown docked next to the terminal. `link` opens the preview in a new
   * tab, through a page of this origin that frames it.
   */
  dockedPreview: { url: string; link: string; port: number; key: number; launch: Launch | undefined } | undefined;
  /** The pane a phone shows in the examples workspace. */
  pane: Pane = "code";
  term?: Terminal;
  editor?: Editor;
  failure?: Failure;
  /** Startup could not open the stored workspace, so Start fresh is offered. */
  unreadable = false;
  startingFresh = false;
  /** Startup finished with the workspace still owned by this tab. */
  ready = false;
  /** Who owns the foreground: nothing, a demo or Restart preparing, or a launch the playground submitted. */
  private phase: Phase = { kind: "idle" };
  /** The launch whose command runs or is about to, even after a demo took the phase. */
  private lastLaunch: Launch | undefined;
  /** The `?demo=` request, read once at construction; startup runs it unless the visitor acted first. */
  private readonly startupDemo: Demo | undefined;
  /** Counts the visitor's own Run, Stop, demo and Restart presses. */
  private userActions = 0;
  private readonly params: URLSearchParams;
  private readonly fit = new FitAddon();
  private readonly terminalOpen = Promise.withResolvers<void>();
  private presence?: WorkspacePresence;
  private runtime?: Runtime;
  private shell?: Shell;
  private previews?: RootPreviews;
  private readonly previewTokens = new Map<number, symbol>();
  private previewKey = 0;
  private message: Status = { text: "", kind: "" };
  /** What this page has to take back when its system ends, the last thing first. */
  private readonly undo: (() => unknown)[] = [];

  constructor(search: string) {
    super();
    this.params = new URLSearchParams(search);
    this.template = projectTemplate(this.params.get("template"));
    this.startupDemo = this.template ? undefined : findDemo(this.params.get("demo"));
    this.activeDemo = this.startupDemo;
    const requested = this.params.get("engine") ?? Engine.Browser;
    if (!isEngine(requested)) throw new TypeError(`Unknown Bun engine: ${requested}`);
    this.engine = requested;
  }

  get status(): Status { return this.message; }

  /** New file, engine and file choices need a started workspace this tab still owns. */
  get locked(): boolean {
    return !this.ready || (this.failure !== undefined && this.failure !== "shell");
  }

  get canRun(): boolean {
    return this.ready && this.phase.kind === "idle" && !this.lastLaunch && this.shell?.state === ShellState.Ready;
  }

  /** A foreground command is running or about to: the Run button offers Stop. */
  get busy(): boolean {
    return this.ready && (this.phase.kind !== "idle" || this.shell?.state === ShellState.Running);
  }

  /** Demos can start while a command runs: the running command (often a server) is stopped first. */
  get canStartDemo(): boolean {
    const isUp = this.shell?.state === ShellState.Ready || this.shell?.state === ShellState.Running;
    return this.ready && isUp && this.phase.kind !== "preparing" && this.failure === undefined;
  }

  private get isKept(): boolean { return this.params.get("mode") !== "memory"; }

  private get workspaceName(): string {
    return this.template ? `playground-${this.template.id}` : "playground";
  }

  // The start and the end

  async start(): Promise<void> {
    if (!isInThisBuild(this.engine)) return this.failStart(new Error(`${copy.engineOptions[this.engine]} is not in this build.`));
    this.term = createTerminal();
    this.term.loadAddon(this.fit);
    this.changed();
    if (!this.isKept) return void await this.open({ filesystem: { storage: "memory" } }).catch(this.failStart);
    const presence = this.presence = joinWorkspace(this.workspaceName, { start: startup => this.openKept(startup) });
    presence.onChange = state => this.presenceChanged(state);
  }

  private openKept({ signal, onStartupStage }: PresenceStartup): Promise<{ dispose(): Promise<void> }> {
    const filesystem = { storage: "opfs", name: this.workspaceName, workspaceOwnership: { onBusy: "wait", signal } } as const;
    return this.open({ filesystem, onStartupStage, signal });
  }

  /** Starts the system and everything that shows it. When a part fails, nothing is left. */
  private async open(options: Omit<Parameters<typeof startSystem>[0], "template">): Promise<{ dispose(): Promise<void> }> {
    try {
      await this.attach(await startSystem({ ...options, template: this.template }));
      return { dispose: () => this.close() };
    } catch (error) {
      await this.close();
      throw error;
    }
  }

  private async attach(runtime: Runtime): Promise<void> {
    const term = this.term!;
    this.runtime = runtime;
    this.undo.push(() => runtime.dispose());
    stage("workspace-ready");
    const editor = this.editor = new Editor(runtime.filesystem, { run: () => this.run(), report: this.report, changed: () => this.changed() });
    this.changed();
    await Promise.all([this.terminalOpen.promise, editor.open(this.template ? `${HOME}/${this.template.editorFile}` : editor.path), this.showServers(runtime, term)]);
    this.watchFiles(runtime, editor);
    this.printWelcomeBanner(term);
    await this.startShell(runtime, term);
    this.ready = true;
    Object.assign(globalThis, { playground: { runtime, fs: runtime.filesystem, shell: this.shell, term, editor, previews: this.previews, engine: this.engine, dispose: () => this.leave() } });
    this.setStatus(`Bun ready · ${copy.engineOptions[this.engine]} · started in ${(performance.now() / 1000).toFixed(1)} s`, "ok");
    this.startRequestedDemo();
  }

  /** Resolves at its first prompt. */
  private startShell(runtime: Runtime, term: Terminal): Promise<void> {
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    const env = { ...SHELL_ENV, ...previewHostEnv(this.previewOrigins) };
    const shell = this.shell = new Shell(runtime, term, {
      cwd: HOME,
      env,
      onState: (state, detail) => {
        stage(`shell-${state}`);
        if (state === ShellState.Ready) resolve();
        if (state === ShellState.Failed) reject(new Error(detail));
        this.shellChanged(state, detail);
      },
    });
    this.undo.push(() => shell.close());
    return promise;
  }

  private shellChanged(state: ShellState, detail = ""): void {
    if (state === ShellState.Failed && this.ready) {
      this.failure = "shell";
      this.report(detail);
    }
    this.changed();
  }

  private readonly failStart = (error: unknown): void => {
    console.error(error);
    this.failure = "startup";
    this.unreadable = error instanceof VfsError && error.code === VfsErrorCode.CorruptDisk;
    const reason = this.unreadable ? "This browser's saved copy of the workspace cannot be opened. Start fresh deletes it and opens a new one. " : "";
    this.setStatus(reason + errorText(error), "error");
  };

  private presenceChanged({ role, error }: PresenceState): void {
    if (role === PresenceRole.Follower) this.setStatus("This workspace is open in another tab. It opens here when that tab closes.");
    if (role !== PresenceRole.Ended) return;
    if (!this.ready) return this.failStart(error ?? new Error("The start was given up."));
    this.failure = "ownership";
    this.setStatus(`This tab has lost the workspace. Unsaved changes are lost. ${error ? errorText(error) : ""}`, "error");
  }

  /** Ends the system. The page can start another one afterwards. */
  private async close(): Promise<void> {
    this.ready = false;
    for (const step of this.undo.splice(0).toReversed()) await Promise.try(step).catch(console.warn);
    this.runtime = this.shell = this.previews = undefined;
    this.closePreview();
  }

  private async leave(): Promise<void> {
    await this.presence?.leave();
    await this.close();
  }

  /** Deletes a workspace that cannot be opened, then reloads into a fresh one. */
  async startFresh(): Promise<void> {
    if (!this.unreadable || this.startingFresh) return;
    this.startingFresh = true;
    this.changed();
    try {
      await this.leave();
      await workspaces.eraseCorrupt(this.workspaceName);
      location.reload();
    } catch (error) {
      this.startingFresh = false;
      const isBusy = isErrno(error, Errno.EBUSY);
      this.setStatus(isBusy ? START_FRESH_BUSY : `Start fresh failed. ${errorText(error)}`, "error");
    }
  }

  // Previews

  private get previewOrigins(): ReturnType<typeof resolvePreviewOriginConfig> {
    return resolvePreviewOriginConfig(location, Reflect.get(globalThis, "__bunwasmPreviewOrigin"));
  }

  private async showServers(runtime: Runtime, term: Terminal): Promise<void> {
    const config = this.previewOrigins;
    const network = await runtime.network();
    if (!config) {
      this.undo.push(followServers(network, { opened: ({ port }) => term.write(noPreviewLine(port)), closed: () => {} }));
      return;
    }
    // The servers belong to this tab, and so do their origins.
    const previews = this.previews = new RootPreviews({ config, identity: `pg-${this.tabId}` });
    this.undo.push(() => previews.dispose());
    this.undo.push(installPreviewLinks(term, previews, this.previewTokens, () => this.editor?.focus()));
    this.undo.push(followServers(network, {
      opened: server => void this.serverOpened(previews, term, server).catch(this.report),
      closed: ({ port }) => this.serverClosed(previews, port),
    }));
  }

  private async serverOpened(previews: RootPreviews, term: Terminal, server: GuestServer): Promise<void> {
    const { port } = server;
    const token = previews.registerListener(port, server);
    this.previewTokens.set(port, token);
    const [launch, state] = await Promise.all([this.launchOf(server), previews.waitUntilRegistered(port, token)]);
    if (this.previewTokens.get(port) !== token) return;
    term.write(previewLine(previews, port, state));
    // Only a server the playground started (Run or a demo) opens the docked preview: its frame sends an HTTP request,
    // which a server typed in the terminal may not expect (a raw TCP test server, for one). Others keep the link.
    if (state === "ready" && launch && !this.template) this.dockPreview(previews, port, launch);
  }

  private serverClosed(previews: RootPreviews, port: number): void {
    const token = this.previewTokens.get(port);
    this.previewTokens.delete(port);
    if (token) previews.unregisterListener(port, token);
    if (this.dockedPreview?.port === port) this.closePreview();
  }

  /** The playground's own command, when the server is one of its foreground processes. */
  private async launchOf({ group }: GuestServer): Promise<Launch | undefined> {
    const launch = this.lastLaunch;
    return launch && group !== undefined && await this.shell?.foregroundGroup() === group ? launch : undefined;
  }

  /** Each announcement gets a fresh frame, so a restarted server is loaded again. */
  private dockPreview(previews: RootPreviews, port: number, launch: Launch): void {
    this.dockedPreview = { url: previews.url(port), link: previews.linkUrl(port), port, key: ++this.previewKey, launch };
    if (launch.demo) this.pane = "preview";
    this.changed();
  }

  /** The preview says for itself when its frame loaded or failed: a page can't look into a frame of another origin. */
  watchPreviewFrame(frame: HTMLIFrameElement, watch: FrameWatch): (() => void) | undefined {
    return this.previews?.watchFrame(frame, watch);
  }

  closePreview(): void {
    this.dockedPreview = undefined;
    if (this.pane === "preview") this.pane = "terminal";
    this.changed();
  }

  // Run, Stop and the demos

  openTerminal(term: Terminal, node: HTMLElement, signal: AbortSignal): void {
    openTerminal(term, this.fit, node, signal);
    this.terminalOpen.resolve();
  }

  chooseEngine(engine: string): void {
    const next = new URL(location.href);
    if (engine === Engine.Browser) next.searchParams.delete("engine");
    else next.searchParams.set("engine", engine);
    location.assign(next);
  }

  /** Saves the open file and runs it by absolute path. Resolves when the command ends. */
  async run(): Promise<void> {
    const { editor } = this;
    if (!this.canRun || !editor) return;
    this.userActions++;
    const launch = newLaunch(editor.path);
    this.setPhase({ kind: "launched", launch });
    try {
      await editor.save();
    } catch (error) {
      this.settle(launch);
      throw error;
    }
    await this.submitLaunch(launch);
  }

  /**
   * Stop: while a demo or Restart is still preparing (or a demo is still in its `cd ~`), cancel
   * it; otherwise Ctrl-C for the foreground command. A second Stop on a playground launch
   * kills it, so a program that handles SIGINT still stops.
   */
  stop(): void {
    this.userActions++;
    const { phase, shell } = this;
    if (phase.kind === "preparing") phase.cancel.abort();
    if (phase.kind === "preparing" || (phase.kind === "launched" && !phase.launch.sent)) {
      this.setPhase({ kind: "idle" });
      shell?.interrupt();
      return;
    }
    // The foreground launch, or one still running after a cancelled demo switch left the phase idle.
    const launch = phase.kind === "launched" ? phase.launch : this.lastLaunch;
    if (launch?.interrupted) {
      void shell?.kill().catch(this.report);
      return;
    }
    if (launch) launch.interrupted = true;
    shell?.interrupt();
  }

  /** Every phase change re-renders, since Run, Stop and the demo buttons all read it. */
  private setPhase(phase: Phase): void {
    this.phase = phase;
    this.changed();
  }

  /** Returns to idle if `launch` still owns the foreground. */
  private settle(launch: Launch): void {
    if (this.phase.kind !== "launched" || this.phase.launch !== launch) return;
    this.setPhase({ kind: "idle" });
  }

  /** A demo first goes to ~ and clears the screen, so it echoes a short `bun run serve.ts`. */
  private async submitLaunch(launch: Launch): Promise<void> {
    const { shell } = this;
    if (!shell) return;
    this.lastLaunch = launch;
    try {
      if (launch.demo) {
        await shell.submit("cd ~");
        await this.clearTerminal();
      }
      if (this.phase.kind !== "launched" || this.phase.launch !== launch) return;
      launch.sent = true;
      await shell.submit(launchCommand(launch, !this.template));
    } finally {
      if (this.lastLaunch === launch) this.lastLaunch = undefined;
      this.settle(launch);
      this.changed();
    }
  }

  private clearTerminal(): Promise<void> {
    const { term } = this;
    if (!term) return Promise.resolve();
    return new Promise(resolve => term.write("", () => { term.clear(); resolve(); }));
  }

  /**
   * Stops the foreground command, creates the demo's missing files (an existing file is the
   * visitor's and is never rewritten), opens its file and runs it from ~.
   */
  async runDemo(demo: Demo): Promise<void> {
    this.userActions++;
    await this.startDemo(demo);
  }

  /** A `?demo=` link starts the demo it named at page load, unless the visitor already pressed something. */
  private startRequestedDemo(): void {
    if (this.startupDemo && this.userActions === 0) void this.startDemo(this.startupDemo).catch(this.report);
  }

  private async startDemo(demo: Demo): Promise<void> {
    const { editor } = this;
    if (!this.canStartDemo || !editor) return;
    this.activeDemo = demo;
    syncDemoParam(demo);
    const path = `${HOME}/${demo.file}`;
    await this.prepareLaunch(newLaunch(path, demo), async (signal) => {
      for (const name of demo.files) {
        if (signal.aborted) return;
        await this.createIfMissing(`${HOME}/${name}`, encoder.encode(examples[name]!));
      }
      if (signal.aborted) return;
      await editor.open(path);
      if (signal.aborted) return;
      if (editor.path === path && editor.dirty(path)) await editor.save();
      this.pane = "terminal";
    });
  }

  /** Restart in the preview bar: reruns the launch that started the previewed server. */
  async restartPreview(): Promise<void> {
    const launch = this.dockedPreview?.launch;
    const { editor } = this;
    if (!launch || !editor || !this.canStartDemo) return;
    this.userActions++;
    if (launch.demo) return this.startDemo(launch.demo);
    await this.prepareLaunch(newLaunch(launch.path), async () => {
      if (editor.path === launch.path && editor.dirty(launch.path)) await editor.save();
    });
  }

  /**
   * The one way a demo or Restart takes the foreground: it stops what runs, prepares while Run
   * and other demos stay out (Stop cancels it), then submits its own launch.
   */
  private async prepareLaunch(launch: Launch, prepare: (signal: AbortSignal) => Promise<void>): Promise<void> {
    const { shell } = this;
    if (!shell || this.phase.kind === "preparing") return;
    const cancel = new AbortController();
    const phase: Phase = { kind: "preparing", cancel };
    this.setPhase(phase);
    try {
      await this.stopForeground(shell, cancel.signal);
      if (cancel.signal.aborted) return;
      await prepare(cancel.signal);
      if (cancel.signal.aborted || !this.owns(phase)) return;
      this.setPhase({ kind: "launched", launch });
      // The launch resolves when the command ends, which for a server is when it is stopped.
      void this.submitLaunch(launch).catch(this.report);
    } finally {
      if (this.owns(phase)) this.setPhase({ kind: "idle" });
    }
  }

  /** The phase may change while awaiting (Stop, another launch), so read it fresh. */
  private owns(phase: Phase): boolean { return this.phase === phase; }

  /** Interrupts the foreground command, then kills it if it ignores the interrupt. Stop ends the wait. */
  private async stopForeground(shell: Shell, signal: AbortSignal): Promise<void> {
    const idle = () => signal.aborted || (shell.state === ShellState.Ready && !this.lastLaunch);
    if (idle()) return;
    shell.interrupt();
    // If this switch is cancelled, the next Stop on that launch kills it.
    if (this.lastLaunch) this.lastLaunch.interrupted = true;
    if (await waitUntil(idle, DEMO_INTERRUPT_MS)) return;
    await shell.kill();
    if (!await waitUntil(idle, DEMO_IDLE_MS)) throw new Error("The running command did not stop. Press Ctrl-C in the terminal, then try again.");
  }

  /** Phones show one pane at a time in the examples workspace. */
  setPane(pane: Pane): void {
    this.pane = pane;
    this.changed();
  }

  // Files

  /** Creates `path` holding `bytes` unless it already exists. The check and create are one filesystem call. */
  private async createIfMissing(path: string, bytes: Uint8Array): Promise<void> {
    try {
      await this.runtime?.filesystem.writeFile(path, bytes, { exclusive: true });
    } catch (error) {
      if (!isErrno(error, Errno.EEXIST)) throw error;
    }
  }

  async newFile(name: string): Promise<void> {
    const { editor } = this;
    if (!editor) return;
    const path = normalize(name, HOME);
    await this.createIfMissing(path, new Uint8Array());
    await editor.open(path);
    editor.focus();
  }

  /** What programs change in ~ shows in the editor. */
  private watchFiles(runtime: Runtime, editor: Editor): void {
    const lifetime = new AbortController();
    const watch = runtime.filesystem.watch(HOME, {
      recursive: true,
      onError: error => { if (!lifetime.signal.aborted) this.report(error); },
      onBatch: batch => {
        if (batch.kind === "closed") return;
        const names = batch.events.map(({ name }) => name);
        const isKnown = batch.kind === "events" && !names.includes(null);
        const paths = names.filter(name => name !== null);
        void (isKnown ? editor.syncPaths(paths, lifetime.signal) : editor.syncFromFs(lifetime.signal)).catch(this.report);
      },
    });
    this.undo.push(() => {
      lifetime.abort();
      watch.close();
    });
  }

  // What the page shows

  readonly report = (error: unknown): void => {
    this.setStatus(String(error), "error");
    this.term?.write(`\x1b[31m${String(error)}\x1b[0m\r\n`);
  };

  private changed(): void { this.dispatchEvent(new Event("change")); }

  private setStatus(text: string, kind: Status["kind"] = ""): void {
    performance.mark("bunwasm:status", { detail: text });
    this.message = { text, kind };
    this.changed();
  }

  private printWelcomeBanner(term: Terminal): void {
    const storage = this.isKept ? "persistent browser storage" : "memory-only browser storage";
    const durability = this.isKept ? "survive" : "do not survive";
    for (const line of [
      "\x1b[1mBun in your browser\x1b[0m: bun.wasm (wasm32-wasip1) in a Web Worker.",
      this.template
        ? `${this.template.label}: run bun install, then bun run dev. Open its preview link, edit ${this.template.editorFile}, and save with Ctrl/Cmd-S.`
        : "Try \x1b[32mbun repl\x1b[0m, \x1b[32mbun run index.ts\x1b[0m, or press Run.",
      `filesystem: ${storage}, preopened at /, cwd ${HOME}; editor saves ${durability} reload`,
    ]) for (const wrapped of wrapWords(line, Math.min(BANNER_COLUMNS, term.cols - 1))) term.writeln(wrapped);
    term.writeln("");
  }
}

/** Keeps `?demo=` in the address so a copied link opens the same demo. */
function syncDemoParam(demo: Demo): void {
  const next = new URL(location.href);
  next.searchParams.set("demo", demo.id);
  history.replaceState(history.state, "", next);
}

/** Resolves true once `done()` holds, or false after `ms`. */
async function waitUntil(done: () => boolean, ms: number): Promise<boolean> {
  const deadline = performance.now() + ms;
  while (!done()) {
    if (performance.now() > deadline) return false;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  return true;
}

/** Boot waterfall marks on the navigation clock, read by sandbox/tests/page-load-profile.ts. */
function stage(name: string): void {
  performance.mark(`bunwasm:stage:${name}`);
}

function createTerminal(): Terminal {
  return new Terminal({
    cursorBlink: true,
    fontFamily: 'ui-monospace, "SF Mono", Menlo, "Cascadia Mono", Consolas, monospace',
    fontSize: typeof window !== "undefined" && window.matchMedia("(max-width: 800px)").matches ? 13 : 14,
    scrollback: 5000,
    theme: { background: "#14151a", foreground: "#e6e6e6", cursor: "#fbf0df", selectionBackground: "#3a3d4a" },
  });
}

const noPreviewLine = (port: number): string => `\x1b[2m[${copy.terminal.previewLabel}] port ${port} is open. This page has no address for previews.\x1b[0m\r\n`;

/** The short `localhost:<port>` text links to the real preview URL. */
function previewLine(previews: RootPreviews, port: number, state: string): string {
  if (state !== "ready") return `\x1b[2m[preview] port ${port}: preview transport is ${state}\x1b[0m\r\n`;
  const url = previews.linkUrl(port);
  return `\x1b[2m[${copy.terminal.previewLabel}]\x1b[0m \x1b]8;;${url}\x07\x1b[4;36mlocalhost:${port}\x1b[0m\x1b]8;;\x07 \x1b[2m${copy.terminal.previewHint}\x1b[0m\r\n`;
}

/** Hard-wraps at spaces so banner lines never break mid-word; ANSI colour codes take no width. */
export function wrapWords(text: string, width: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(" ")) {
    const candidate = line ? `${line} ${word}` : word;
    if (line && visibleLength(candidate) > width) {
      lines.push(line);
      line = word;
    } else line = candidate;
  }
  return lines.concat([line]);
}

/** Text width without SGR colour sequences (ESC [ ... m). */
export function visibleLength(text: string): number {
  return text.split("\x1b[").reduce((length, part, index) => length + (index === 0 ? part : part.replace(/^[0-9;]*m/, "")).length, 0);
}

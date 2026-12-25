import type { Extension } from "@codemirror/state";
import { TypedEventTarget } from "@remix-run/component";
import { FitAddon } from "@xterm/addon-fit";
import type { Terminal } from "@xterm/xterm";
import type { Runtime } from "waffle";
import { Editor, followFiles } from "../../web/src/editor";
import { HOME } from "../../web/src/examples";
import { Engine, isEngine, isInThisBuild } from "../../web/src/playground/engines";
import { type PreviewOriginConfig, previewHostEnv, resolvePreviewOriginConfig } from "../../web/src/preview-origin/protocol";
import { errorText, measureStartup } from "../../web/src/startup";
import { createTerminal, openTerminal } from "../../web/src/terminal-mount";
import { type Undo, Workspace, WorkspaceState, workspaceTrouble } from "../../web/src/workspace";
import { DevServer, ServerState } from "./dev-server";
import { DEV_PORT, openPreviews, PreviewState, type ProjectPreviews } from "./preview";
import { folderOf, hiddenIn, Projects } from "./projects";
import { defaultTemplate, selectTemplate, type Template, templates } from "./template-catalog";

export interface Status { readonly text: string; readonly kind: "" | "ok" | "error" }
/** What the preview bar says of the dev server. */
export interface ServerStatus { readonly state: "starting" | "up" | "down"; readonly text: string }

const NAME = "sandbox";
const SAVE_DELAY_MS = 350;
/** With less than this left, a failed install or write is taken for a lack of storage. */
const ROOM_BYTES = 256 * 1024 * 1024;
const ENV = { HOME, USER: "user", PATH: "/usr/bin:/bin", TERM: "xterm-256color", COLORTERM: "truecolor", TMPDIR: "/tmp", LANG: "C.UTF-8", PORT: String(DEV_PORT), CI: "true" };

async function language(path: string): Promise<Extension | undefined> {
  if (path.endsWith(".css")) return (await import("@codemirror/lang-css")).css();
  if (/\.html?$/.test(path)) return (await import("@codemirror/lang-html")).html();
  return undefined;
}

async function isAlmostFull(): Promise<boolean> {
  const { quota = Infinity, usage = 0 } = await navigator.storage.estimate();
  return quota - usage < ROOM_BYTES;
}

/** The sandbox page: a project made from a template, its dev server, and the preview beside the editor. */
export class Sandbox extends TypedEventTarget<{ change: Event }> {
  readonly engine: Engine;
  template: Template;
  term: Terminal | undefined;
  editor: Editor | undefined;
  /** Counts the editors, since the page places each one anew. */
  editorKey = 0;
  status: Status = { text: "starting…", kind: "" };
  server: ServerStatus = { state: "starting", text: "starting…" };
  /** The system doesn't run here, and the page has to load again before it can. */
  isBroken = false;
  /** The visitor's last command is still at work. */
  isBusy = false;
  isUnreadable = false;
  private readonly fit = new FitAddon();
  private readonly terminalOpen = Promise.withResolvers<void>();
  private readonly workspace: Workspace;
  /** The browser keeps the projects. */
  private readonly isKept: boolean;
  private runtime: Runtime | undefined;
  private projects: Projects | undefined;
  private devServer: DevServer | undefined;
  /** Where previews can be. Without it a dev server runs unseen. */
  private origins: PreviewOriginConfig | null = null;
  private network: Awaited<ReturnType<Runtime["network"]>> | undefined;
  private previews: ProjectPreviews | undefined;
  private frame: HTMLIFrameElement | undefined;
  private endFollow: () => void = () => {};
  /** Since when the visitor waits for a page that isn't shown yet. */
  private asked: number | undefined;

  constructor(search: string) {
    super();
    const params = new URLSearchParams(search);
    this.template = selectTemplate(params.get("template"));
    const engine = params.get("engine") ?? Engine.Browser;
    if (!isEngine(engine)) throw new TypeError(`Unknown Bun engine: ${engine}`);
    this.engine = engine;
    this.isKept = params.get("mode") !== "memory";
    this.workspace = new Workspace({
      name: this.isKept ? NAME : undefined,
      prepare: async (files, signal) => {
        const projects = this.projects = new Projects(files);
        await this.withRoom(() => projects.open(this.template, signal));
      },
      attach: (runtime, undo) => this.attach(runtime, undo),
      onState: (state, error) => this.workspaceChanged(state, error),
    });
  }

  /** The files of the project, as paths inside it. */
  get files(): string[] { return this.editor?.files.map(path => path.slice(this.folder.length + 1)) ?? []; }
  get openFile(): string { return this.editor?.path.slice(this.folder.length + 1) ?? ""; }
  /** Opens the preview in a tab of its own. */
  get previewLink(): string | undefined {
    const port = this.previews?.preview.port;
    return port === undefined || this.server.state !== "up" ? undefined : this.previews?.linkUrl(port);
  }
  get canChange(): boolean { return this.workspace.state === WorkspaceState.Ready && !this.isBusy; }
  private get folder(): string { return folderOf(this.template); }

  start(): void {
    this.term = createTerminal();
    this.term.loadAddon(this.fit);
    this.changed();
    if (isInThisBuild(this.engine)) return this.workspace.start();
    this.isBroken = true;
    this.say(`The engine ${this.engine} is not in this build.`, "error");
  }

  openTerminal(term: Terminal, node: HTMLElement, signal: AbortSignal): void {
    openTerminal(term, this.fit, node, signal);
    this.terminalOpen.resolve();
  }

  attachPreview(frame: HTMLIFrameElement): void {
    this.frame = frame;
    this.previews?.preview.attach(frame);
  }

  // What the visitor asks for

  async open(file: string): Promise<void> { await this.editor?.open(`${this.folder}/${file}`); }

  chooseEngine(engine: string): void {
    const next = new URL(location.href);
    if (engine === Engine.Browser) next.searchParams.delete("engine");
    else next.searchParams.set("engine", engine);
    location.assign(next);
  }

  /** Stops the dev server, and starts that of another project. */
  chooseTemplate(id: string): Promise<void> {
    return this.change(async () => {
      await this.editor?.saveAll();
      await this.devServer?.stop();
      this.template = selectTemplate(id);
      keepInAddress(this.template);
      await this.withRoom(() => this.projects!.open(this.template));
      await this.showProject();
    });
  }

  restart(): Promise<void> {
    return this.change(async () => {
      await this.editor?.saveAll();
      await this.startServer();
    });
  }

  /** Puts the template in the place of the visitor's project. */
  reset(): Promise<void> {
    return this.change(async () => {
      await this.devServer?.stop();
      await this.withRoom(() => this.projects!.reset(this.template));
      await this.showProject();
    });
  }

  /** Deletes all projects when the browser's copy of them can't be opened. */
  async startFresh(): Promise<void> {
    if (!this.isUnreadable || this.isBusy) return;
    this.isBusy = true;
    this.changed();
    await this.workspace.erase().then(() => location.reload(), error => {
      this.isBusy = false;
      this.say(`Start fresh failed. Close other tabs of this page, then try again. ${errorText(error)}`, "error");
    });
  }

  private async change(work: () => Promise<void>): Promise<void> {
    if (!this.canChange) return;
    this.isBusy = true;
    this.changed();
    try {
      await work();
    } catch (error) {
      this.report(error);
    } finally {
      this.isBusy = false;
      this.changed();
    }
  }

  // The system

  private async attach(runtime: Runtime, undo: Undo): Promise<void> {
    const term = this.term!;
    this.runtime = runtime;
    undo(() => {
      this.runtime = this.devServer = this.network = undefined;
    });
    this.origins = resolvePreviewOriginConfig(location, Reflect.get(globalThis, "__bunwasmPreviewOrigin"));
    [this.network] = await Promise.all([runtime.network(), this.terminalOpen.promise]);
    undo(() => this.closePreviews());
    const devServer = this.devServer = new DevServer(runtime, term, {
      env: { ...ENV, ...previewHostEnv(this.origins) },
      onState: (state, detail) => this.serverChanged(state, detail),
      installFailed: () => this.makeRoom(),
    });
    undo(() => devServer.close());
    undo(() => this.endFollow());
    await this.showProject();
    Object.assign(globalThis, { sandbox: { runtime, fs: runtime.filesystem, term, page: this, dispose: () => this.workspace.leave() } });
  }

  /** Shows the files of the project in a new editor, and starts its dev server. */
  private async showProject(): Promise<void> {
    const { filesystem } = this.runtime!;
    this.endFollow();
    this.editor?.close();
    this.editorKey++;
    const editor = this.editor = new Editor(filesystem, {
      root: this.folder,
      hidden: hiddenIn(this.template),
      autosaveMs: SAVE_DELAY_MS,
      language,
      report: this.report,
      changed: () => this.changed(),
    });
    this.changed();
    this.endFollow = followFiles(filesystem, this.folder, editor, this.report);
    await this.showPreviews();
    await Promise.all([editor.open(`${this.folder}/${this.template.editorFile}`), this.startServer()]);
  }

  private async showPreviews(): Promise<void> {
    await this.closePreviews();
    const { origins: config, network, term, isKept } = this;
    if (!config || !network || !term) return;
    const identity = await this.projects!.previewIdentity(this.template);
    const { preview } = this.previews = openPreviews({ config, identity, isKept, network, term, onState: (state, port) => this.previewChanged(state, port) });
    if (this.frame) preview.attach(this.frame);
  }

  private async closePreviews(): Promise<void> {
    const { previews } = this;
    this.previews = undefined;
    await previews?.close();
  }

  private async startServer(): Promise<void> {
    this.asked = performance.now();
    await this.devServer?.start(this.folder);
  }

  private async makeRoom(): Promise<boolean> {
    if (!await isAlmostFull() || !await this.projects!.makeRoom(this.template, templates)) return false;
    this.term?.write("\x1b[2mThe browser's storage is almost full. The packages of the project that was used longest ago are gone; its files are kept.\x1b[0m\r\n");
    return true;
  }

  private async withRoom(work: () => Promise<void>): Promise<void> {
    for (;;) {
      const failure = await work().then(() => undefined, (error: unknown) => ({ error }));
      if (!failure) return;
      if (!await this.makeRoom()) throw failure.error;
    }
  }

  // What the page shows

  private workspaceChanged(state: WorkspaceState, error: unknown): void {
    this.isUnreadable = state === WorkspaceState.Unreadable;
    if (state === WorkspaceState.Starting || state === WorkspaceState.Ready) return this.changed();
    if (state === WorkspaceState.Waiting) {
      this.server = { state: "down", text: "runs in another tab" };
      return this.say("The sandbox is open in another tab. It opens here when that tab closes.");
    }
    console.error(error);
    this.isBroken = true;
    this.server = { state: "down", text: "not running" };
    this.say(workspaceTrouble(state, error), "error");
  }

  private serverChanged(state: ServerState, detail = ""): void {
    if (state === ServerState.Down) {
      this.server = { state: "down", text: detail };
      return this.say(`${detail} · press Restart`, "error");
    }
    if (state === ServerState.Running && !this.previews) return this.runsUnseen();
    const text = state === ServerState.Installing ? "bun install…" : "bun run dev…";
    this.server = { state: "starting", text };
    this.say(text);
  }

  private runsUnseen(): void {
    this.server = { state: "up", text: "bun run dev" };
    this.say("The dev server runs. This page has no address for previews.");
  }

  private previewChanged(state: PreviewState, port?: number): void {
    if (state === PreviewState.Gone) return this.changed();
    this.server = { state: "up", text: `localhost:${port}` };
    if (state === PreviewState.Loading) {
      this.asked ??= performance.now();
      return this.say("loading the preview…");
    }
    if (state === PreviewState.Failed) return this.say("The preview failed to load · press Restart", "error");
    const { asked } = this;
    // The page has only loaded itself again.
    if (asked === undefined) return;
    this.asked = undefined;
    measureStartup("preview", asked);
    this.say(`dev server ready in ${((performance.now() - asked) / 1000).toFixed(1)} s`, "ok");
  }

  readonly report = (error: unknown): void => {
    console.error(error);
    this.say(errorText(error), "error");
  };

  private changed(): void { this.dispatchEvent(new Event("change")); }

  private say(text: string, kind: Status["kind"] = ""): void {
    performance.mark("bunwasm:status", { detail: text });
    this.status = { text, kind };
    this.changed();
  }
}

/** So that a copied link opens the same project. */
function keepInAddress({ id }: Template): void {
  const next = new URL(location.href);
  if (id === defaultTemplate.id) next.searchParams.delete("template");
  else next.searchParams.set("template", id);
  history.replaceState(history.state, "", next);
}

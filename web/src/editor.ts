import { javascript } from "@codemirror/lang-javascript";
import { EditorState, Prec, type Extension } from "@codemirror/state";
import { oneDark } from "@codemirror/theme-one-dark";
import { EditorView, keymap } from "@codemirror/view";
import { basicSetup } from "codemirror";
import type { Runtime } from "waffle";

type Filesystem = Pick<Runtime["filesystem"], "lookup" | "readText" | "sync" | "writeFile">;

export interface EditorOptions {
  /** The folder whose files it edits. */
  readonly root: string;
  /** What Ctrl/Cmd-Enter does. */
  readonly run?: () => Promise<void>;
  readonly report: (error: unknown) => void;
  /** The file list, the open file, a dirty marker or the save state changed. */
  readonly changed: () => void;
  /** Saves so long after the last key. Without it only `save` does. */
  readonly autosaveMs?: number;
  /** Names that the file list leaves out. Without it these are the packages. */
  readonly hidden?: ReadonlySet<string>;
}
export type SaveState = { readonly text: string; readonly kind: "" | "ok" | "error" };

/** What a package manager writes, and what it keeps for the next time. Nobody edits it, and there are too many files to list them at each change. */
const HIDDEN: ReadonlySet<string> = new Set(["node_modules", ".bun"]);

function matchesChangedPath(openPath: string, changedPaths: ReadonlySet<string>): boolean {
  if (changedPaths.has(openPath)) return true;
  for (const changed of changedPaths) {
    if (changed === "" || openPath.startsWith(`${changed}/`) || changed.startsWith(`${openPath}/`)) {
      return true;
    }
  }
  return false;
}

/**
 * Here and not in an app that uses the editor: CodeMirror takes only extensions that were made with its own copy of
 * `@codemirror/state`, and each app's folder has another one.
 */
async function coloursFor(path: string): Promise<Extension> {
  if (path.endsWith(".css")) return (await import("@codemirror/lang-css")).css();
  if (/\.html?$/.test(path)) return (await import("@codemirror/lang-html")).html();
  return javascript({ typescript: /\.(m|c)?tsx?$/.test(path), jsx: path.endsWith("x") });
}

/** One CodeMirror view over the files of a folder. Each file keeps its own state, so undo survives tab switches. */
export class Editor {
  readonly view: EditorView;
  path = "";
  /** The files in the folder without packages, plus open documents whose file was deleted. */
  files: string[] = [];
  saveState: SaveState = { text: "", kind: "" };
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private states = new Map<string, EditorState>();
  private saved = new Map<string, string>();
  private pathRevision = new Map<string, number>();
  private inFlightCount = new Map<string, number>();
  private deferredSync = new Set<string>();
  private saveChain: Promise<void> = Promise.resolve();
  private saveBusy = false;
  private opened = false;
  private openRevision = 0;
  /** Counts what this class changes in `files` itself, so that an older list doesn't undo it. */
  private filesRevision = 0;
  private listing: Promise<unknown> = Promise.resolve();
  private nextListing: Promise<void> | undefined;

  constructor(private readonly fs: Filesystem, private readonly options: EditorOptions) {
    // The view starts detached; the editor pane places view.dom.
    this.view = new EditorView({ state: EditorState.create({ extensions: [basicSetup, oneDark, EditorState.readOnly.of(true)] }) });
  }

  private bumpPathRevision(path: string): number {
    const next = (this.pathRevision.get(path) ?? 0) + 1;
    this.pathRevision.set(path, next);
    return next;
  }

  private async extensions(path: string): Promise<Extension[]> {
    const { run, report, changed } = this.options;
    return [
      basicSetup,
      await coloursFor(path),
      oneDark,
      EditorView.lineWrapping,
      // Ahead of basicSetup, whose default keymap binds Mod-Enter to "insert blank line".
      Prec.high(keymap.of([
        { key: "Mod-s", preventDefault: true, run: () => (void this.save().catch(report), true) },
        { key: "Mod-Enter", preventDefault: true, run: () => (void run?.().catch(report), true) },
      ])),
      EditorView.updateListener.of((u) => {
        if (!u.docChanged) return;
        this.bumpPathRevision(path);
        this.saveSoon(path);
        changed();
      }),
    ];
  }

  private async stateFor(path: string, signal?: AbortSignal): Promise<EditorState | undefined> {
    let state = this.states.get(path);
    if (!state) {
      if (signal?.aborted) return undefined;
      const text = await this.fs.readText(path) ?? "";
      if (signal?.aborted) return undefined;
      // Another open may have populated (and edited) this file while the read was pending.
      state = this.states.get(path);
      if (state) return state;
      const extensions = await this.extensions(path);
      if (signal?.aborted) return undefined;
      state = this.states.get(path);
      if (state) return state;
      state = EditorState.create({ doc: text, extensions });
      this.states.set(path, state);
      this.saved.set(path, text);
    }
    return state;
  }

  dirty(path: string): boolean {
    const state = path === this.path ? this.view.state : this.states.get(path);
    return state !== undefined && state.doc.toString() !== this.saved.get(path);
  }

  async open(path: string, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) return;
    const revision = ++this.openRevision;
    if (path !== this.path || !this.opened) {
      await this.stateFor(path, signal);
      if (signal?.aborted || revision !== this.openRevision) return;
      const target = this.states.get(path);
      if (!target) {
        await this.ensureActiveFileFallback(signal);
        await this.refreshFiles(signal);
        return;
      }
      // Keep path and view paired until the requested state is ready. Typing and saves
      // during the read still belong to the file currently on screen.
      if (this.opened && this.path && this.states.has(this.path)) this.states.set(this.path, this.view.state);
      this.path = path;
      this.view.setState(target);
      this.opened = true;
    }
    await this.refreshFiles(signal);
  }

  private setSaveState(text: string, kind: SaveState["kind"] = ""): void {
    this.saveState = { text, kind };
    this.options.changed();
  }

  private saveSoon(path: string): void {
    const { autosaveMs } = this.options;
    if (autosaveMs === undefined) return;
    this.saveState = { text: "editing…", kind: "" };
    clearTimeout(this.timers.get(path));
    // The save state says when it failed.
    this.timers.set(path, setTimeout(() => void this.save(path).catch(() => {}), autosaveMs));
  }

  /** Writes what is not written yet, before a program reads it. */
  async saveAll(): Promise<void> {
    await Promise.all(Array.from(this.states.keys()).filter(path => this.dirty(path)).map(path => this.save(path)));
  }

  /** Lets go of the open files. What is not saved is lost. */
  close(): void {
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    this.states.clear();
    this.openRevision++;
    this.filesRevision++;
    this.view.destroy();
  }

  async save(path = this.path): Promise<void> {
    const state = path === this.path ? this.view.state : this.states.get(path);
    if (!path || !state) return;
    clearTimeout(this.timers.get(path));
    const text = state.doc.toString();
    this.inFlightCount.set(path, (this.inFlightCount.get(path) ?? 0) + 1);
    const perform = async () => {
      await this.fs.writeFile(path, text);
      await this.fs.sync();
      this.saved.set(path, text);
      await this.refreshFiles();
    };
    const next = this.saveBusy
      ? this.saveChain.then(perform, perform)
      : perform();
    this.saveBusy = true;
    const tracked = next.catch(() => {});
    this.saveChain = tracked;
    void tracked.then(() => {
      if (this.saveChain === tracked) this.saveBusy = false;
    });
    try {
      await next;
      if (!this.dirty(path)) this.setSaveState("saved", "ok");
    } catch (error) {
      this.setSaveState(`not saved: ${String(error)}`, "error");
      throw error;
    } finally {
      const remaining = (this.inFlightCount.get(path) ?? 1) - 1;
      if (remaining <= 0) {
        this.inFlightCount.delete(path);
        if (this.deferredSync.delete(path)) {
          void this.syncPaths([path]).catch(this.options.report);
        }
      } else {
        this.inFlightCount.set(path, remaining);
      }
    }
  }

  async syncPaths(relativeOrAbsolutePaths: readonly string[], signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) return;
    const absSet = new Set(
      relativeOrAbsolutePaths.map((p) => (p.startsWith("/") ? p : `${this.options.root}/${p}`)),
    );
    if (this.opened && this.path && this.states.has(this.path)) {
      this.states.set(this.path, this.view.state);
    }
    for (const path of Array.from(this.states.keys())) {
      if (signal?.aborted) return;
      if (matchesChangedPath(path, absSet)) {
        await this.syncFile(path, signal);
      }
    }
    if (signal?.aborted) return;
    await this.ensureActiveFileFallback(signal);
    if (signal?.aborted) return;
    await this.refreshFiles(signal);
  }

  /** Pick up files created, changed or deleted by bun.wasm, the shell, or peer tabs. Unsaved edits win. */
  async syncFromFs(signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) return;
    if (this.opened && this.path && this.states.has(this.path)) {
      this.states.set(this.path, this.view.state);
    }
    for (const path of Array.from(this.states.keys())) {
      if (signal?.aborted) return;
      await this.syncFile(path, signal);
    }
    if (signal?.aborted) return;
    await this.ensureActiveFileFallback(signal);
    if (signal?.aborted) return;
    await this.refreshFiles(signal);
  }

  private async ensureActiveFileFallback(signal?: AbortSignal): Promise<void> {
    if (signal?.aborted || (this.path && this.states.has(this.path))) return;
    const revision = this.openRevision;
    const list = await this.list();
    if (signal?.aborted || revision !== this.openRevision) return;
    const first = list[0];
    if (first) {
      await this.open(first, signal);
      return;
    }
    this.path = "";
    this.view.setState(EditorState.create({ extensions: [EditorState.readOnly.of(true)] }));
    this.options.changed();
  }

  private async syncFile(path: string, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) return;
    if ((this.inFlightCount.get(path) ?? 0) > 0) {
      this.deferredSync.add(path);
      return;
    }
    const revBefore = this.pathRevision.get(path) ?? 0;
    const text = await this.fs.readText(path);
    if (signal?.aborted) return;
    if ((this.inFlightCount.get(path) ?? 0) > 0) {
      this.deferredSync.add(path);
      return;
    }
    const revAfter = this.pathRevision.get(path) ?? 0;
    const dirtyNow = this.dirty(path) || revAfter !== revBefore;
    if (text === undefined) {
      if (!dirtyNow) {
        this.states.delete(path);
        this.saved.delete(path);
        if (this.path === path) {
          this.path = "";
          this.view.setState(EditorState.create({ extensions: [EditorState.readOnly.of(true)] }));
        }
      }
      return;
    }
    if (text === this.saved.get(path) || dirtyNow) return;
    const state = path === this.path ? this.view.state : this.states.get(path);
    if (!state) return;
    this.saved.set(path, text);
    const next = state.update({ changes: { from: 0, to: state.doc.length, insert: text } }).state;
    this.states.set(path, next);
    if (path === this.path) this.view.setState(next);
  }

  /** One folder after the other: the page may have only so many of them open. */
  private async list(): Promise<string[]> {
    const { root, hidden = HIDDEN } = this.options;
    const found: string[] = [];
    const folders = [root];
    for (const folder of folders) {
      const entry = await this.fs.lookup(folder);
      if (entry?.kind !== "dir") continue;
      for (const [name, { kind }] of entry.children) {
        if (hidden.has(name)) continue;
        (kind === "dir" ? folders : found).push(`${folder}/${name}`);
      }
    }
    return found.toSorted();
  }

  /** A program can change files faster than they are listed. Whoever asks during a listing shares the one after it. */
  private refreshFiles(signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) return Promise.resolve();
    this.nextListing ??= this.listing.then(() => {
      this.nextListing = undefined;
      const files = this.readFiles(signal);
      this.listing = files.catch(() => {});
      return files;
    });
    return this.nextListing;
  }

  private async readFiles(signal?: AbortSignal): Promise<void> {
    const revision = ++this.filesRevision;
    const files = await this.list();
    if (signal?.aborted || revision !== this.filesRevision) return;
    for (const path of this.states.keys()) if (!files.includes(path)) files.push(path);
    this.files = files;
    this.options.changed();
  }

  focus(): void {
    this.view.focus();
  }
}

/** What programs change in the folder shows in the editor, until the answer is called. */
export function followFiles(files: Pick<Runtime["filesystem"], "watch">, root: string, editor: Editor, report: (error: unknown) => void): () => void {
  const lifetime = new AbortController();
  const { signal } = lifetime;
  const watch = files.watch(root, {
    recursive: true,
    onError: error => { if (!signal.aborted) report(error); },
    onBatch: batch => {
      if (batch.kind === "closed") return;
      const names = batch.events.map(({ name }) => name);
      const isKnown = batch.kind === "events" && !names.includes(null);
      const paths = names.filter(name => name !== null);
      void (isKnown ? editor.syncPaths(paths, signal) : editor.syncFromFs(signal)).catch(report);
    },
  });
  return () => {
    lifetime.abort();
    watch.close();
  };
}

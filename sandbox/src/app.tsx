import { on, type Handle } from "@remix-run/component";
import { EditorPane } from "./editor-pane";
import { FileTree } from "./file-tree";
import { PreviewPane } from "./preview-pane";
import type { Sandbox } from "./sandbox";
import { TerminalPane } from "./terminal-pane";
import { templates } from "./template-catalog";
import { type Engine, isInThisBuild } from "../../web/src/playground/engines";
import { copy } from "../../web/src/playground/showcase-copy";
import { SiteBrand, SiteNav } from "../../web/src/site-header";

type Props = { sandbox: Sandbox };

/** A clockwise arrow: restart the dev server. */
function RestartIcon() {
  return () => (
    <svg class="icon" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
      <path d="M13 8a5 5 0 1 1-1.46-3.54" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" />
      <path d="M13 2.5V5h-2.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" />
    </svg>
  );
}

/** A bin: Reset template discards the project's changes, so it must not look like Restart. */
function ResetIcon() {
  return () => (
    <svg class="icon" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
      <path d="M2.5 4.5h11M6 4.5V3h4v1.5M4 4.5l.7 8.5h6.6l.7-8.5M6.8 7v4M9.2 7v4" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
    </svg>
  );
}

const ENGINE_OPTIONS = Object.entries(copy.engineOptions) as [Engine, string][];

export function App(handle: Handle<Props>) {
  const { sandbox } = handle.props;
  sandbox.addEventListener("change", () => void handle.update(), { signal: handle.signal });
  return () => (
    <>
      <Header sandbox={sandbox} />
      <main>
        <FileTree sandbox={sandbox} />
        <EditorPane sandbox={sandbox} />
        <PreviewPane sandbox={sandbox} />
        <TerminalPane sandbox={sandbox} />
      </main>
    </>
  );
}

function Header(handle: Handle<Props>) {
  const { sandbox } = handle.props;
  const chooseTemplate = on<HTMLSelectElement>("change", event => void sandbox.chooseTemplate(event.currentTarget.value));
  const chooseEngine = on<HTMLSelectElement>("change", event => sandbox.chooseEngine(event.currentTarget.value));
  const reset = on<HTMLButtonElement>("click", () => {
    if (!confirm(`Reset ${sandbox.template.label} to its template? All your changes in this project will be deleted.`)) return;
    void sandbox.reset();
  });
  const restart = on<HTMLButtonElement>("click", () => void sandbox.restart());
  const reload = on<HTMLButtonElement>("click", () => location.reload());
  const startFresh = on<HTMLButtonElement>("click", () => {
    if (!confirm("Delete this browser's saved projects and start again? Their files cannot be opened and will be lost.")) return;
    void sandbox.startFresh();
  });
  return () => {
    const { status, isBroken, isBusy } = sandbox;
    const locked = !sandbox.canChange;
    return (
      <header>
        <SiteBrand />
        <SiteNav current="sandbox" sandboxHref="./" playgroundHref="./playground/?demo=serve" />
        <span id="status" role="status" aria-live="polite" data-kind={status.kind}>{status.text}</span>
        <label class="engine template-choice">
          <span class="label">Template</span>
          <select id="template" aria-label="App template" title="App template" disabled={locked} mix={chooseTemplate}>
            {templates.map(template => <option value={template.id} selected={sandbox.template.id === template.id}>{template.label}</option>)}
          </select>
        </label>
        <label class="engine">
          <span class="label">Engine</span>
          <select id="engine" aria-label="JavaScript engine" title="JavaScript engine (loads the page again)" mix={chooseEngine}>
            {ENGINE_OPTIONS.map(([value, label]) => <option value={value} selected={value === sandbox.engine} disabled={!isInThisBuild(value)}>{label}</option>)}
          </select>
        </label>
        {sandbox.isUnreadable
          ? <button id="start-fresh" type="button" title="Delete the projects that cannot be opened and start again" disabled={isBusy} mix={startFresh}>Start fresh</button>
          : <button id="reset" type="button" aria-label="Reset template" title="Discard this project and restore its template" disabled={locked} mix={reset}><ResetIcon /><span class="label">Reset template</span></button>}
        {isBroken
          ? <button id="restart" type="button" title="Load the page again" mix={reload}>Reload</button>
          : <button id="restart" type="button" aria-label="Restart" title="Restart the dev server" disabled={locked} mix={restart}><RestartIcon /><span class="label">Restart</span></button>}
      </header>
    );
  };
}

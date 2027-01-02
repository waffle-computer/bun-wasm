import { on, ref, type Handle } from "@remix-run/component";
import type { Editor } from "../../web/src/editor";
import type { Sandbox } from "./sandbox";

export function EditorPane(handle: Handle<{ sandbox: Sandbox }>) {
  return () => {
    const { sandbox } = handle.props;
    const { editor } = sandbox;
    const saveState = editor?.saveState;
    return (
      <section class="pane editor-pane" aria-label="Editor">
        <div class="bar">
          <select
            id="file-select" aria-label="File" disabled={sandbox.isBroken}
            mix={on("change", (event) => void sandbox.open(event.currentTarget.value).catch(sandbox.report))}
          >
            {sandbox.files.map((path) => <option key={path} value={path} selected={path === sandbox.openFile}>{path}</option>)}
          </select>
          <span id="file-name">{sandbox.openFile}</span>
          <span id="save-state" aria-live="polite" data-kind={saveState?.kind}>{saveState?.text}</span>
        </div>
        {editor ? <EditorHost key={sandbox.editorKey} view={editor.view} /> : <div id="editor" />}
      </section>
    );
  };
}

/** Places the editor's CodeMirror view; the view, its documents and undo history belong to the editor. */
function EditorHost(handle: Handle<Pick<Editor, "view">>) {
  const place = ref((node, signal) => {
    const { view } = handle.props;
    node.append(view.dom);
    view.requestMeasure();
    signal.addEventListener("abort", () => view.dom.remove());
  });
  return () => <div id="editor" mix={place} />;
}

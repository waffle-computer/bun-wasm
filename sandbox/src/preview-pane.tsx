import { ref, type Handle } from "@remix-run/component";
import type { Sandbox } from "./sandbox";

export function PreviewPane(handle: Handle<{ sandbox: Sandbox }>) {
  // The sandbox gives the frame its address: each start of a dev server loads it again, even at the same one.
  const attach = ref((node) => handle.props.sandbox.attachPreview(node as HTMLIFrameElement));
  return () => {
    const { previewLink, server: { state, text } } = handle.props.sandbox;
    return (
      <section class="pane preview-pane" aria-label="Preview">
        <div class="bar">
          <span class="dot" id="server-dot" aria-hidden="true" data-state={state}></span>
          <a id="preview-url" href={previewLink} target="_blank" rel="noopener" title="Open the preview in a new tab">{text}</a>
          <a
            id="open-preview" href={previewLink} target="_blank" rel="noopener" title="Open the preview in a new tab"
            aria-disabled={previewLink === undefined}
          >↗</a>
        </div>
        {/* A preview on its own origin stays cross-origin isolated only when the frame says so. */}
        <iframe id="preview" title="App preview" allow="cross-origin-isolated" mix={attach}></iframe>
      </section>
    );
  };
}

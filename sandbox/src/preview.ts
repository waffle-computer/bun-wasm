/** Shows the dev server in the page's frame: which of its ports, when to load it, and how that went. */
import type { Terminal } from "@xterm/xterm";
import type { PreviewOriginConfig } from "../../web/src/preview-origin/protocol";
import { type FrameWatch, RootPreviews } from "../../web/src/preview-origin/root-previews";
import { followServers, type GuestServer } from "../../web/src/servers";
import { linkLocalUrls } from "../../web/src/terminal-links";

export const PreviewState = { Loading: "loading", Shown: "shown", Failed: "failed", Gone: "gone" } as const;
export type PreviewState = (typeof PreviewState)[keyof typeof PreviewState];
type Previews = Pick<RootPreviews, "registerListener" | "unregisterListener" | "url" | "waitUntilRegistered" | "watchFrame">;

/** The port that the page asks a dev server to use. Some open others beside it, for hot updates. */
export const DEV_PORT = 5173;
/** A server that has only just opened its port can refuse the first request. */
const RETRIES = 4;
const RETRY_MS = 250;

export class Preview {
  /** By port, the oldest first. */
  private readonly servers = new Map<number, symbol>();
  private frame: HTMLIFrameElement | undefined;
  private shown: symbol | undefined;
  /** Ends the watch over the last load of the frame. */
  private endLoad: () => void = () => {};

  constructor(private readonly previews: Previews, private readonly onState: (state: PreviewState, port?: number) => void) {}

  /** The port that the frame shows. */
  get port(): number | undefined { return this.servers.has(DEV_PORT) ? DEV_PORT : this.servers.keys().next().value; }

  attach(frame: HTMLIFrameElement): void {
    this.frame = frame;
    this.shown = undefined;
    this.choose();
  }

  opened(server: GuestServer): void {
    this.servers.set(server.port, this.previews.registerListener(server.port, server));
    this.choose();
  }

  closed({ port }: GuestServer): void {
    const token = this.servers.get(port);
    if (!token) return;
    this.servers.delete(port);
    this.previews.unregisterListener(port, token);
    this.choose();
  }

  close(): void { this.endLoad(); }

  private choose(): void {
    const { port } = this;
    const token = port === undefined ? undefined : this.servers.get(port);
    if (token === this.shown) return;
    this.endLoad();
    this.shown = token;
    if (port === undefined || !token) return this.onState(PreviewState.Gone);
    this.onState(PreviewState.Loading, port);
    void this.load(port, token);
  }

  private async load(port: number, token: symbol): Promise<void> {
    const { frame, previews } = this;
    const state = await previews.waitUntilRegistered(port, token);
    if (!frame || this.shown !== token) return;
    if (state === "failed") return this.onState(PreviewState.Failed, port);
    const url = previews.url(port);
    const lifetime = new AbortController();
    let tries = 0;
    const watch: FrameWatch = {
      loaded: () => this.onState(PreviewState.Shown, port),
      failed: transient => {
        if (!transient || tries === RETRIES) return this.onState(PreviewState.Failed, port);
        const timer = setTimeout(() => { frame.src = url; }, RETRY_MS * ++tries);
        lifetime.signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
      },
    };
    const endWatch = previews.watchFrame(frame, watch);
    this.endLoad = () => {
      this.endLoad = () => {};
      lifetime.abort();
      endWatch();
    };
    frame.src = url;
  }
}

export interface PreviewsOptions {
  readonly config: PreviewOriginConfig;
  /** What the addresses come from. */
  readonly identity: string;
  /** The cookies outlive the page. */
  readonly isKept: boolean;
  readonly network: Parameters<typeof followServers>[0];
  /** Links to a server in it open the preview. */
  readonly term: Terminal;
  readonly onState: ConstructorParameters<typeof Preview>[1];
}

/** The previews of one project: every server that runs while it is open. */
export interface ProjectPreviews {
  readonly preview: Preview;
  linkUrl(port: number): string;
  close(): Promise<void>;
}

export function openPreviews({ config, identity, isKept, network, term, onState }: PreviewsOptions): ProjectPreviews {
  const previews = new RootPreviews({ config, identity, persistCookies: isKept });
  const preview = new Preview(previews, onState);
  const endFollow = followServers(network, { opened: server => preview.opened(server), closed: server => preview.closed(server) });
  const links = linkLocalUrls(term, previews);
  return {
    preview,
    linkUrl: port => previews.linkUrl(port),
    close() {
      links.dispose();
      endFollow();
      preview.close();
      return previews.dispose();
    },
  };
}

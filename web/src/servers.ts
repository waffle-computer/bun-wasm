/** Which servers the programs have, one for each port, with the way to them that a preview needs. */
import type { Runtime } from "waffle";
import type { PreviewServer } from "waffle/preview";

type Network = Pick<Awaited<ReturnType<Runtime["network"]>>, "getListenerSnapshot" | "resolveListener" | "subscribeListeners">;
type Listener = ReturnType<Network["getListenerSnapshot"]>[number];

export interface GuestServer extends PreviewServer {
  readonly port: number;
  /** The process group that it belongs to. */
  readonly group: number | undefined;
}

export interface ServersOptions {
  readonly opened: (server: GuestServer) => void;
  readonly closed: (server: GuestServer) => void;
}

interface Known {
  readonly generation: number;
  readonly server: GuestServer;
}

/** A program can listen on one port with a socket for IPv4 and one for IPv6. The older one counts as long as it is there. */
function byPort(listeners: readonly Listener[]): Map<number, Listener> {
  const all = new Map<number, Listener>();
  for (const listener of listeners.toSorted((a, b) => a.route.generation - b.route.generation)) {
    if (!all.has(listener.route.port)) all.set(listener.route.port, listener);
  }
  return all;
}

function serverOf(network: Network, { route, owner }: Listener): GuestServer | undefined {
  const way = network.resolveListener(route);
  if (!way) return undefined;
  return {
    port: route.port,
    group: owner.kind === "process" ? owner.job : undefined,
    request: (_port, request, sink, options) => way.request(request, sink, options),
    connect: (_port, sink, options) => way.connect(sink, options),
  };
}

/** Tells of each server that is there now, and of every change until the answer is called. */
export function followServers(network: Network, { opened, closed }: ServersOptions): () => void {
  const known = new Map<number, Known>();
  const look = (): void => {
    const now = byPort(network.getListenerSnapshot());
    for (const [port, { generation, server }] of Array.from(known)) {
      if (now.get(port)?.route.generation === generation) continue;
      known.delete(port);
      closed(server);
    }
    for (const [port, listener] of now) {
      const server = known.has(port) ? undefined : serverOf(network, listener);
      if (!server) continue;
      known.set(port, { generation: listener.route.generation, server });
      opened(server);
    }
  };
  const unsubscribe = network.subscribeListeners(look);
  look();
  return unsubscribe;
}

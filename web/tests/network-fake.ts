// The network natives of crates/bunwasm-runtime/src/network_natives.rs with both ends of every
// connection in memory: the same codes, texts and moments at which something fails.
const ERROR = -1;
const AGAIN = -2;
const BADF = -3;
/** The bytes on their way in one direction before a writer has to wait. */
const ROOM = 1 << 20;
const LONGEST_PATH = 4096;
const LONGEST_NAME = 108;
const LOOPBACK = "127.0.0.1";

type Address = { family: "IPv4"; address: string; port: number } | { family: "Unix"; path: string | null };
type Failure = { name: string; message: string; code: string; syscall: string; hostname?: string };
class Direction {
  chunks: Uint8Array[] = [];
  size = 0;
  ended = false;
  /** Nobody reads this any more. */
  abandoned = false;
}
type Stream = { kind: "stream"; input: Direction; output: Direction; local: Address; peer: Address; failure?: Failure };
type Listener = { kind: "listener"; local: Address; key: string; waiting: Stream[] };

const tcp = (port: number): Address => ({ family: "IPv4", address: LOOPBACK, port });

function failed(syscall: string, code: string, target: string): Failure {
  return { name: "Error", message: `${syscall} ${code} ${target}`.trimEnd(), code, syscall };
}

function pathProblem(path: string): string | undefined {
  const length = new TextEncoder().encode(path).length;
  if (path.startsWith("\0")) return path.length === 1 || length > LONGEST_NAME ? "EINVAL" : undefined;
  if (path.includes("\0")) return "EINVAL";
  if (!path) return "ENOENT";
  return length > LONGEST_PATH ? "ENAMETOOLONG" : undefined;
}

export function fakeNetwork() {
  const handles = new Map<number, Stream | Listener>();
  const listeners = new Map<string, Listener>();
  const closed: number[] = [];
  /** `listen` and `connect` of paths. */
  const pathCalls: ["listen" | "connect", string][] = [];
  let lastHandle = 0;
  let nextPort = 40_000;
  let lastFailure: Failure | undefined;

  function keep(resource: Stream | Listener): number {
    handles.set(++lastHandle, resource);
    return lastHandle;
  }
  function refuse(failure: Failure): number {
    lastFailure = failure;
    return ERROR;
  }
  function stream(handle: number): Stream | undefined {
    const resource = handles.get(handle);
    return resource?.kind === "stream" ? resource : undefined;
  }
  function listen(key: string, local: Address): number {
    const listener: Listener = { kind: "listener", key, local, waiting: [] };
    listeners.set(key, listener);
    return keep(listener);
  }
  /** Why nobody answers is a failure of the stream. */
  function connect(key: string, local: Address, peer: Address, refusal: Failure): number {
    const input = new Direction(), output = new Direction();
    const client: Stream = { kind: "stream", input, output, local, peer };
    const listener = listeners.get(key);
    if (listener) listener.waiting.push({ kind: "stream", input: output, output: input, local: listener.local, peer: local });
    else client.failure = refusal;
    return keep(client);
  }

  const natives = {
    hostWants(handle: number, writes: boolean): Uint8Array {
      return new Uint8Array(Int32Array.of(writes ? 1 : 0, handle).buffer);
    },
    hostListen(host: string, port: number): number {
      const taken = port || nextPort++;
      if (!listeners.has(String(taken))) return listen(String(taken), tcp(taken));
      return refuse({ ...failed("listen", "EADDRINUSE", `${host}:${port}`), message: `Failed to start server. Is port ${port} in use?` });
    },
    hostListenPath(path: string): number {
      pathCalls.push(["listen", path]);
      const code = pathProblem(path) ?? (listeners.has(path) ? "EADDRINUSE" : undefined);
      return code ? refuse(failed("listen", code, path)) : listen(path, { family: "Unix", path });
    },
    hostConnect(host: string, port: number): number {
      const refusal = ["localhost", LOOPBACK].includes(host)
        ? failed("connect", "ECONNREFUSED", `${LOOPBACK}:${port}`)
        : { ...failed("getaddrinfo", "ENOTFOUND", host), hostname: host };
      return connect(String(port), tcp(nextPort++), tcp(port), refusal);
    },
    hostConnectPath(path: string): number {
      pathCalls.push(["connect", path]);
      const code = pathProblem(path) ?? (path.startsWith("\0") ? "ECONNREFUSED" : "ENOENT");
      return connect(path, { family: "Unix", path: null }, { family: "Unix", path }, failed("connect", code, path));
    },
    hostAccept(handle: number): number {
      const listener = handles.get(handle);
      if (listener?.kind !== "listener") return BADF;
      const client = listener.waiting.shift();
      return client ? keep(client) : AGAIN;
    },
    hostRead(handle: number, room = 65_536): Uint8Array | number {
      const input = stream(handle)?.input;
      if (!input) return BADF;
      const chunk = input.chunks.shift();
      if (!chunk) return input.ended ? 0 : AGAIN;
      if (chunk.length > room) input.chunks.unshift(chunk.subarray(room));
      const bytes = chunk.slice(0, room);
      input.size -= bytes.length;
      return bytes;
    },
    hostWrite(handle: number, bytes: Uint8Array): number {
      const from = stream(handle);
      if (!from) return BADF;
      if (from.failure) return ERROR;
      const { output } = from;
      if (bytes.length === 0) return 0;
      if (output.ended || output.abandoned) {
        from.failure = failed("write", "EPIPE", "");
        return ERROR;
      }
      const count = Math.min(bytes.length, ROOM - output.size);
      if (count === 0) return AGAIN;
      output.chunks.push(bytes.slice(0, count));
      output.size += count;
      return count;
    },
    hostShutdown(handle: number): number {
      const from = stream(handle);
      if (!from) return BADF;
      from.output.ended = true;
      return 0;
    },
    hostClose(handle: number): number {
      const resource = handles.get(handle);
      if (!resource) return BADF;
      handles.delete(handle);
      closed.push(handle);
      if (resource.kind === "listener") {
        listeners.delete(resource.key);
        return 0;
      }
      resource.output.ended = true;
      resource.input.abandoned = true;
      return 0;
    },
    hostLocalPort(handle: number): number {
      const local = handles.get(handle)?.local;
      if (!local) return BADF;
      return local.family === "Unix" ? 0 : local.port;
    },
    hostLocalAddr(handle: number): string | number {
      const local = handles.get(handle)?.local;
      return local ? JSON.stringify(local) : BADF;
    },
    hostPeerAddr(handle: number): string | number {
      const peer = stream(handle)?.peer;
      return peer ? JSON.stringify(peer) : BADF;
    },
    hostError(handle: number): string {
      const failure = handle === 0 ? lastFailure : stream(handle)?.failure;
      return JSON.stringify(failure ?? { name: "Error", message: "network error" });
    },
  };
  return {
    natives, closed, pathCalls,
    /** The paths that somebody listens at. */
    paths: () => Array.from(listeners.values()).flatMap(({ local }) => local.family === "Unix" ? [local.path] : []),
  };
}

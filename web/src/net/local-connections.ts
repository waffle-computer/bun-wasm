/**
 * The page's end of a Unix socket in the programs' file tree, as connections that carry bytes.
 * The kernel hands over a `MessagePort`: programs that connect come in as events, and each read
 * and write is one question with one answer.
 */

/** What the port of a local listener is asked for, and what comes over it. */
const LocalOp = {
  Send: "send",
  Receive: "receive",
  Close: "close",
  Accepted: "accepted",
  Reply: "reply",
} as const;

/** What a question gets once nobody answers any more: the connection isn't there. */
const GONE = 8;

/** The most bytes in one question. */
export const MOST_BYTES = 64 * 1024;

type Question =
  | { readonly op: typeof LocalOp.Send; readonly client: number; readonly data: Uint8Array<ArrayBuffer> }
  | { readonly op: typeof LocalOp.Receive; readonly client: number; readonly length: number; readonly capacity: number }
  | { readonly op: typeof LocalOp.Close; readonly client: number };

type Event =
  | { readonly op: typeof LocalOp.Accepted; readonly client: number }
  | {
    readonly op: typeof LocalOp.Reply;
    readonly id: number;
    readonly errno: number;
    readonly data?: Uint8Array;
    readonly count?: number;
  };

type Reply = Extract<Event, { op: typeof LocalOp.Reply }>;

/** One program that has connected. At most one read and one write at a time. */
export interface LocalConnection {
  /** What the program sent next, or nothing when it sends no more. */
  read(): Promise<Uint8Array | undefined>;
  /** Resolves when the kernel has taken all of it. Rejects when the program is gone. */
  write(bytes: Uint8Array): Promise<void>;
  close(): void;
}

class LocalConnectionError extends Error {
  constructor(operation: string, readonly errno: number) {
    super(`A local connection could not ${operation} (error ${errno})`);
    this.name = "LocalConnectionError";
  }
}

/** Calls `accept` for each program that connects, until the returned function is called. That ends all connections. */
export function acceptLocal(port: MessagePort, accept: (connection: LocalConnection) => void): () => void {
  const waiting = new Map<number, (reply: Reply) => void>();
  let last = 0;
  let isOver = false;

  const ask = (question: Question, transfer: Transferable[] = []): Promise<Reply> => {
    const id = ++last;
    if (isOver) return Promise.resolve({ op: LocalOp.Reply, id, errno: GONE });
    return new Promise(resolve => {
      waiting.set(id, resolve);
      port.postMessage({ ...question, id }, transfer);
    });
  };

  const connection = (client: number): LocalConnection => ({
    async read() {
      const reply = await ask({ op: LocalOp.Receive, client, length: MOST_BYTES, capacity: 0 });
      if (reply.errno !== 0) throw new LocalConnectionError("read", reply.errno);
      return reply.data?.byteLength ? reply.data : undefined;
    },
    async write(bytes) {
      for (let at = 0; at < bytes.byteLength;) {
        const data = bytes.slice(at, at + MOST_BYTES);
        const length = data.byteLength;
        const reply = await ask({ op: LocalOp.Send, client, data }, [data.buffer]);
        if (reply.errno !== 0) throw new LocalConnectionError("write", reply.errno);
        at += reply.count ?? length;
      }
    },
    close() {
      void ask({ op: LocalOp.Close, client });
    },
  });

  port.onmessage = ({ data: event }: MessageEvent<Event>) => {
    if (event.op === LocalOp.Accepted) {
      accept(connection(event.client));
      return;
    }
    waiting.get(event.id)?.(event);
    waiting.delete(event.id);
  };
  return () => {
    isOver = true;
    port.onmessage = null;
    port.close();
    for (const [id, answer] of waiting) answer({ op: LocalOp.Reply, id, errno: GONE });
    waiting.clear();
  };
}

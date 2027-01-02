/** The kernel's side of a local listener, with programs that connect from the test. */

interface Asked { id: number; op: string; client: number; data?: Uint8Array; length?: number }

const Errno = { None: 0, BadFile: 8, BrokenPipe: 64 } as const;

/** Bytes on their way, and whoever waits for some. */
class Way {
  private bytes: Uint8Array[] = [];
  private isOver = false;
  private waiting: (() => void) | undefined;

  put(bytes: Uint8Array): boolean {
    if (this.isOver) return false;
    this.bytes.push(bytes);
    this.waiting?.();
    return true;
  }

  end(): void {
    this.isOver = true;
    this.waiting?.();
  }

  async take(most: number): Promise<Uint8Array> {
    while (this.bytes.length === 0 && !this.isOver) {
      await new Promise<void>(resolve => { this.waiting = resolve; });
    }
    const first = this.bytes.shift() ?? new Uint8Array(0);
    if (first.byteLength > most) this.bytes.unshift(first.subarray(most));
    return first.subarray(0, most);
  }
}

export interface FakeProgram {
  send(bytes: Uint8Array | string): void;
  /** One piece of what the service sent. Empty after the end. */
  receive(): Promise<Uint8Array>;
  /** All that comes until the service closes. */
  receiveAll(): Promise<Uint8Array<ArrayBuffer>>;
  close(): void;
}

export function fakeLocalListener() {
  const { port1: port, port2: kernel } = new MessageChannel();
  const programs = new Map<number, { toService: Way; toProgram: Way }>();
  const closed: number[] = [];

  const reply = async (asked: Asked): Promise<{ errno: number; data?: Uint8Array; count?: number }> => {
    const program = programs.get(asked.client);
    if (!program) return { errno: Errno.BadFile };
    if (asked.op === "receive") return { errno: Errno.None, data: await program.toService.take(asked.length ?? 0) };
    if (asked.op === "send") {
      const data = asked.data ?? new Uint8Array(0);
      return program.toProgram.put(data) ? { errno: Errno.None, count: data.byteLength } : { errno: Errno.BrokenPipe };
    }
    programs.delete(asked.client);
    closed.push(asked.client);
    program.toProgram.end();
    program.toService.end();
    return { errno: Errno.None };
  };

  kernel.onmessage = ({ data }: MessageEvent<Asked>) => {
    void reply(data).then(answer => kernel.postMessage({ op: "reply", id: data.id, ...answer }));
  };

  const connect = (): FakeProgram => {
    const client = programs.size + closed.length + 1;
    const program = { toService: new Way(), toProgram: new Way() };
    programs.set(client, program);
    kernel.postMessage({ op: "accepted", client, credentials: { pid: client, uid: 0, gid: 0 } });
    const receive = () => program.toProgram.take(Number.MAX_SAFE_INTEGER);
    return {
      send: bytes => {
        program.toService.put(typeof bytes === "string" ? new TextEncoder().encode(bytes) : bytes);
      },
      receive,
      async receiveAll() {
        const pieces: Uint8Array[] = [];
        for (let piece = await receive(); piece.byteLength > 0; piece = await receive()) pieces.push(piece);
        return new Uint8Array(await new Blob(pieces.map(piece => new Uint8Array(piece))).arrayBuffer());
      },
      close: () => {
        program.toService.end();
        program.toProgram.end();
      },
    };
  };

  return { port, connect, closed, dispose: () => kernel.close() };
}

/**
 * The page's part of shared memory in `worker_threads`. A worker is a child process of its program, and the page
 * hands shared objects from one to the other, and ends the workers of a program that is over. Who is whose child only
 * the kernel says. What a program says can be a lie, because its scripts have the port too.
 */
import { type Bundle, PARENT, type ReadyBuffers, Sent, type SharedObject, UNANSWERED_LIMIT } from "./protocol.js";

/** What this needs of the `ConnectedProgram` of `@waffle-os/runtime`. */
export interface ConnectedProgram {
  readonly pid: number;
  readonly process: symbol;
  readonly parent: symbol;
  readonly port: MessagePort;
  readonly ended: AbortSignal;
  kill(): void;
}

const isSharedObject = (value: unknown): value is SharedObject =>
  value instanceof SharedArrayBuffer || value instanceof WebAssembly.Module || value instanceof WebAssembly.Memory;
const areSharedObjects = (value: unknown): value is SharedObject[] => Array.isArray(value) && value.every(isSharedObject);
const isReadyBuffer = (value: unknown): value is ReadyBuffers["buffers"][number] =>
  Array.isArray(value) && value.length === 2 && typeof value[0] === "number" && value[1] instanceof SharedArrayBuffer;
const areReadyBuffers = (value: unknown): value is ReadyBuffers => typeof value === "object" && value !== null
  && "buffers" in value && Array.isArray(value.buffers) && value.buffers.every(isReadyBuffer)
  && "forget" in value && Array.isArray(value.forget) && value.forget.every(number => typeof number === "number");

/** What one program gets from another. */
type Parcel = { readonly objects: Bundle } | { readonly ready: ReadyBuffers };

class Member {
  /** The programs that this one has started, by process ID. */
  private readonly children = new Map<number, Member>();
  /** For children that haven't connected yet. */
  private readonly waiting = new Map<number, Parcel[]>();
  private counter: Int32Array | undefined;
  private unanswered = 0;
  hasEnded = false;
  /** A worker is a thread to its program, and none of those is left when the program is over. Other children go on. */
  private isWorker = false;

  constructor(private readonly program: ConnectedProgram, private parent: Member | undefined, private readonly answerSoon: (member: Member) => void) {
    program.port.onmessage = ({ data }: MessageEvent<unknown>) => this.receive(data);
    parent?.adopt(this);
  }

  answer(): void {
    if (this.counter) {
      Atomics.add(this.counter, 0, this.unanswered);
      Atomics.notify(this.counter, 0);
    }
    this.unanswered = 0;
  }

  end(): void {
    if (this.hasEnded) return;
    this.hasEnded = true;
    this.program.port.close();
    this.waiting.clear();
    this.parent?.lose(this);
    this.parent = undefined;
    for (const child of this.children.values()) child.orphan();
    this.children.clear();
  }

  private adopt(child: Member): void {
    const { pid } = child.program;
    this.children.set(pid, child);
    for (const parcel of this.waiting.get(pid) ?? []) child.deliver(PARENT, parcel);
    this.waiting.delete(pid);
  }

  private lose(child: Member): void {
    const { pid } = child.program;
    if (this.children.get(pid) !== child) return;
    this.children.delete(pid);
    this.deliver(pid, { objects: null });
  }

  /**
   * Its own workers go first, in the same step. To hear of its end can take seconds in Chromium, and in WebKit a script that
   * computes in WebAssembly never lets the page know.
   */
  private kill(): void {
    this.end();
    this.program.kill();
  }

  private orphan(): void {
    this.parent = undefined;
    if (this.isWorker) this.kill();
  }

  /** Its parent can be gone before it says this, and even before it has connected. */
  private endWithParent(): void {
    this.isWorker = true;
    if (!this.parent) this.kill();
  }

  private deliver(from: number, parcel: Parcel): void {
    if (this.hasEnded) return;
    this.program.port.postMessage({ from, ...parcel });
  }

  private receive(message: unknown): void {
    if (this.hasEnded) return;
    if (this.unanswered === 0) this.answerSoon(this);
    this.unanswered++;
    // Bun waits for answers. What doesn't would fill the page's memory.
    if (this.unanswered > UNANSWERED_LIMIT) {
      this.kill();
      return;
    }
    if (typeof message !== "object" || message === null || !("kind" in message)) return;
    if (message.kind === Sent.Counter && "word" in message) this.countIn(message.word);
    if (message.kind === Sent.Worker) this.endWithParent();
    if (message.kind === Sent.Objects && "to" in message && "objects" in message && areSharedObjects(message.objects)) this.pass(message.to, { objects: message.objects });
    if (message.kind === Sent.Ready && "to" in message && "ready" in message && areReadyBuffers(message.ready)) this.pass(message.to, { ready: message.ready });
    if (message.kind === Sent.Gone && "worker" in message && typeof message.worker === "number") this.waiting.delete(message.worker);
  }

  private countIn(word: unknown): void {
    if (word instanceof SharedArrayBuffer && word.byteLength === Int32Array.BYTES_PER_ELEMENT) this.counter ??= new Int32Array(word);
  }

  private pass(to: unknown, parcel: Parcel): void {
    if (typeof to !== "number") return;
    if (to === PARENT) {
      this.parent?.deliver(this.program.pid, parcel);
      return;
    }
    const child = this.children.get(to);
    if (child) {
      child.deliver(PARENT, parcel);
      return;
    }
    const waiting = this.waiting.get(to) ?? [];
    waiting.push(parcel);
    this.waiting.set(to, waiting);
  }
}

/** Runs each of them in a task behind the messages that are there already. A timer would be slow in a tab in the background. */
function laterTasks(): (member: Member) => void {
  const { port1, port2 } = new MessageChannel();
  const members = new Set<Member>();
  port1.onmessage = () => {
    for (const member of members) member.answer();
    members.clear();
  };
  return member => {
    if (members.size === 0) port2.postMessage(null);
    members.add(member);
  };
}

/** Answers the `connect` of an adapter. */
export function shareObjects(): (program: ConnectedProgram) => void {
  const members = new Map<symbol, Member>();
  const started = new WeakSet<symbol>();
  const answerSoon = laterTasks();
  return program => {
    // An `exec` keeps the process. What runs in it from then on is nobody's worker.
    const isFirst = !started.has(program.process), parent = members.get(program.parent);
    started.add(program.process);
    const member = new Member(program, isFirst && !parent?.hasEnded ? parent : undefined, answerSoon);
    members.set(program.process, member);
    program.ended.addEventListener("abort", () => {
      if (members.get(program.process) === member) members.delete(program.process);
      member.end();
    });
  };
}

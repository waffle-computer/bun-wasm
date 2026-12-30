/**
 * The page's part of shared memory in `worker_threads`. A worker is a child process of its program, and the page
 * hands shared objects from one to the other. Who is whose child only the kernel says. What a program says can be
 * a lie, because its scripts have the port too.
 */
import { type FromPage, PARENT, Sent, type SharedObject, UNANSWERED_LIMIT } from "./protocol.js";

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

class Member {
  /** The programs that this one has started, by process ID. */
  private readonly children = new Map<number, Member>();
  /** Objects for children that haven't connected yet. */
  private readonly waiting = new Map<number, SharedObject[][]>();
  private counter: Int32Array | undefined;
  private unanswered = 0;
  private hasEnded = false;

  constructor(private readonly program: ConnectedProgram, private parent: Member | undefined, private readonly answerSoon: (member: Member) => void) {
    program.port.onmessage = ({ data }: MessageEvent<unknown>) => this.receive(data);
    if (parent) parent.adopt(this);
    // A worker whose parent is gone already would wait for the shared memory in its `workerData`.
    else this.orphan();
  }

  answer(): void {
    if (this.counter) {
      Atomics.add(this.counter, 0, this.unanswered);
      Atomics.notify(this.counter, 0);
    }
    this.unanswered = 0;
  }

  end(): void {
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
    for (const objects of this.waiting.get(pid) ?? []) child.deliver(PARENT, objects);
    this.waiting.delete(pid);
  }

  private lose(child: Member): void {
    const { pid } = child.program;
    if (this.children.get(pid) !== child) return;
    this.children.delete(pid);
    this.deliver(pid, null);
  }

  private orphan(): void {
    this.parent = undefined;
    this.deliver(PARENT, null);
  }

  private deliver(from: number, objects: FromPage["objects"]): void {
    if (this.hasEnded) return;
    this.program.port.postMessage({ from, objects } satisfies FromPage);
  }

  private receive(message: unknown): void {
    if (this.hasEnded) return;
    if (this.unanswered === 0) this.answerSoon(this);
    this.unanswered++;
    // Bun waits for answers. What doesn't would fill the page's memory.
    if (this.unanswered > UNANSWERED_LIMIT) {
      this.program.kill();
      return;
    }
    if (typeof message !== "object" || message === null || !("kind" in message)) return;
    if (message.kind === Sent.Counter && "word" in message) this.countIn(message.word);
    if (message.kind === Sent.Objects && "to" in message && "objects" in message) this.pass(message.to, message.objects);
    if (message.kind === Sent.Gone && "worker" in message && typeof message.worker === "number") this.waiting.delete(message.worker);
  }

  private countIn(word: unknown): void {
    if (word instanceof SharedArrayBuffer && word.byteLength === Int32Array.BYTES_PER_ELEMENT) this.counter ??= new Int32Array(word);
  }

  private pass(to: unknown, objects: unknown): void {
    if (typeof to !== "number" || !areSharedObjects(objects)) return;
    if (to === PARENT) {
      this.parent?.deliver(this.program.pid, objects);
      return;
    }
    const child = this.children.get(to);
    if (child) {
      child.deliver(PARENT, objects);
      return;
    }
    const waiting = this.waiting.get(to) ?? [];
    waiting.push(objects);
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
    const isFirst = !started.has(program.process);
    started.add(program.process);
    const member = new Member(program, isFirst ? members.get(program.parent) : undefined, answerSoon);
    members.set(program.process, member);
    program.ended.addEventListener("abort", () => {
      if (members.get(program.process) === member) members.delete(program.process);
      member.end();
    });
  };
}

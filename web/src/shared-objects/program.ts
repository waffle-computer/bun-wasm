/**
 * The program's part of shared memory in `worker_threads`: what it sends to its parent and to its workers over the
 * page, and what has come from them. See page.ts.
 */
import { type Bundle, type FromPage, type FromProgram, PARENT, Sent, type SharedObject, UNANSWERED_LIMIT } from "./protocol.ts";
import { ReadyStock, type ReadyWorker } from "./ready-buffers.ts";

/** The way to the parent or to one worker. Each `send` there is one `next` here, in the same order. */
export interface ObjectLink {
  send(objects: readonly SharedObject[]): void;
  /** Undefined while they are on their way, and null when nothing more comes from a worker. A worker never outlives its parent. */
  next(): Bundle | undefined;
  /** Numbers in the place of these, if the other end has them all. Then they need no `send`, and `take` there answers them. */
  numbersOf(objects: readonly SharedObject[]): readonly number[] | undefined;
  /** The buffers with these numbers. As with `next`, they can still be on their way when a worker has just started. */
  take(numbers: readonly number[]): readonly SharedObject[] | undefined;
  close(): void;
}

export interface SharedObjects {
  /** Others with the same memory behind them, as a message makes them. Throws when one of them can't be shared. */
  copy(objects: readonly SharedObject[]): readonly SharedObject[];
  /** Only a worker asks for this one, and from then on it ends with its parent. */
  linkToParent(): ObjectLink;
  linkToWorker(pid: number): ObjectLink;
}

export interface ObjectPort extends SharedObjects {
  /** Is called when something has come. */
  onNews: () => void;
  /** Waits until the page has got everything. Firefox can lose what it hasn't when the program ends. */
  settle(): void;
  /** For the constructor that scripts get. */
  readonly stock: ReadyStock;
}

interface Inbox {
  readonly arrived: (readonly SharedObject[])[];
  readonly ready: Map<number, SharedArrayBuffer>;
  hasEnded: boolean;
}

/** A page that answers nothing for so long has lost the program. */
const PATIENCE_MS = 10_000;
// Scripts can replace all of these later.
const clone = globalThis.structuredClone.bind(globalThis);
const now = performance.now.bind(performance);
const { load, wait } = Atomics;
const NativeSharedArrayBuffer = SharedArrayBuffer;

export function openObjectPort(port: MessagePort): ObjectPort {
  const answered = new Int32Array(new NativeSharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
  const inboxes = new Map<number, Inbox>();
  const stock = new ReadyStock();
  let sent = 0;

  /** Waits while more than these have no answer. */
  function waitForAnswers(most: number): void {
    const end = now() + PATIENCE_MS;
    for (;;) {
      const seen = load(answered, 0);
      const left = end - now();
      if (sent - seen <= most || left <= 0) return;
      wait(answered, 0, seen, left);
    }
  }
  function post(message: FromProgram): void {
    if (sent === 0 && message.kind !== Sent.Counter) post({ kind: Sent.Counter, word: answered.buffer });
    waitForAnswers(UNANSWERED_LIMIT - 1);
    port.postMessage(message);
    sent++;
  }
  function link(relative: number, worker?: ReadyWorker): ObjectLink {
    const inbox: Inbox = { arrived: [], ready: new Map(), hasEnded: false };
    inboxes.set(relative, inbox);
    return {
      send(objects) {
        if (!inbox.hasEnded) post({ kind: Sent.Objects, to: relative, objects });
      },
      next: () => inbox.arrived.shift() ?? (inbox.hasEnded ? null : undefined),
      numbersOf: objects => inbox.hasEnded ? undefined : worker?.use(objects),
      take(numbers) {
        const buffers = numbers.map(number => inbox.ready.get(number)).filter(buffer => buffer !== undefined);
        if (buffers.length < numbers.length) return undefined;
        for (const number of numbers) inbox.ready.delete(number);
        return buffers;
      },
      close() {
        if (inboxes.get(relative) !== inbox) return;
        inboxes.delete(relative);
        worker?.close();
        // What was sent before a worker has connected waits in the page.
        if (relative !== PARENT && sent > 0) post({ kind: Sent.Gone, worker: relative });
      },
    };
  }
  // It is there before the first message can come.
  const parent = link(PARENT);
  const objects: ObjectPort = {
    onNews() {},
    stock,
    copy(values) {
      const copies = clone(values);
      stock.noteCopies(values, copies);
      return copies;
    },
    linkToParent() {
      post({ kind: Sent.Worker });
      return parent;
    },
    linkToWorker: pid => link(pid, stock.open(ready => post({ kind: Sent.Ready, to: pid, ready }))),
    settle: () => waitForAnswers(0),
  };
  port.onmessage = ({ data }: MessageEvent<FromPage>) => {
    const inbox = inboxes.get(data.from);
    if (!inbox) return;
    if ("ready" in data) {
      for (const number of data.ready.forget) inbox.ready.delete(number);
      for (const [number, buffer] of data.ready.buffers) inbox.ready.set(number, buffer);
      objects.onNews();
      return;
    }
    if (data.objects) inbox.arrived.push(data.objects);
    else inbox.hasEnded = true;
    objects.onNews();
  };
  return objects;
}

/**
 * The program's part of shared memory in `worker_threads`: what it sends to its parent and to its workers over the
 * page, and what has come from them. See page.ts.
 */
import { type FromPage, type FromProgram, PARENT, Sent, type SharedObject, UNANSWERED_LIMIT } from "./protocol.ts";

/** The way to the parent or to one worker. Each `send` there is one `next` here, in the same order. */
export interface ObjectLink {
  send(objects: readonly SharedObject[]): void;
  /** Undefined while they are on their way, and null when nothing more comes. */
  next(): readonly SharedObject[] | null | undefined;
  close(): void;
}

export interface SharedObjects {
  /** Others with the same memory behind them, as a message makes them. Throws when one of them can't be shared. */
  copy(objects: readonly SharedObject[]): readonly SharedObject[];
  linkToParent(): ObjectLink;
  linkToWorker(pid: number): ObjectLink;
}

export interface ObjectPort extends SharedObjects {
  /** Is called when something has come. */
  onNews: () => void;
  /** Waits until the page has got everything. Firefox can lose what it hasn't when the program ends. */
  settle(): void;
}

interface Inbox {
  readonly arrived: (readonly SharedObject[])[];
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
  function link(relative: number): ObjectLink {
    const inbox: Inbox = { arrived: [], hasEnded: false };
    inboxes.set(relative, inbox);
    return {
      send(objects) {
        if (!inbox.hasEnded) post({ kind: Sent.Objects, to: relative, objects });
      },
      next: () => inbox.arrived.shift() ?? (inbox.hasEnded ? null : undefined),
      close() {
        if (inboxes.get(relative) !== inbox) return;
        inboxes.delete(relative);
        // What was sent before a worker has connected waits in the page.
        if (relative !== PARENT && sent > 0) post({ kind: Sent.Gone, worker: relative });
      },
    };
  }
  // It is there before the first message can come.
  const parent = link(PARENT);
  const objects: ObjectPort = {
    onNews() {},
    copy: values => clone(values),
    linkToParent: () => parent,
    linkToWorker: link,
    settle: () => waitForAnswers(0),
  };
  port.onmessage = ({ data }: MessageEvent<FromPage>) => {
    const inbox = inboxes.get(data.from);
    if (!inbox) return;
    if (data.objects) inbox.arrived.push(data.objects);
    else inbox.hasEnded = true;
    objects.onNews();
  };
  return objects;
}

/**
 * Small buffers that every worker gets before the program uses them. A browser gives a new buffer to a Worker in its
 * event loop only, and a worker that stands in `Atomics.wait` until its next task comes doesn't go there. When the
 * task has a new signal of 4 bytes with it, as in Angular's build, nobody can give it to the worker. So
 * `new SharedArrayBuffer(4)` answers one that the worker has already, and the message only says which.
 */
import type { ReadyBuffers, SharedObject } from "./protocol.ts";

/** Room for one number or for two, as signals have. */
const LENGTHS = [Int32Array.BYTES_PER_ELEMENT, 2 * Int32Array.BYTES_PER_ELEMENT];
const STOCK = 64;
/** So many of those that the program has taken stay known to a worker that hasn't got them in a message. */
const REMEMBERED = 64;
type Entry = ReadyBuffers["buffers"][number];
// Scripts get another constructor.
const NativeSharedArrayBuffer = SharedArrayBuffer;

interface Reader {
  /** What the worker has and no message has named yet. */
  readonly known: Set<number>;
  send(news: ReadyBuffers): void;
}

export interface ReadyWorker {
  /** The numbers of these, if the worker has them all. It has each of them for one message. */
  use(objects: readonly SharedObject[]): readonly number[] | undefined;
  close(): void;
}

export class ReadyStock {
  private readonly spare = new Map(LENGTHS.map((length): [number, Entry[]] => [length, []]));
  private readonly numbers = new WeakMap<SharedObject, number>();
  private readonly readers = new Set<Reader>();
  private taken: number[] = [];
  private nextNumber = 0;

  /** One of this length that the workers have. */
  take(byteLength: number): SharedArrayBuffer | undefined {
    const spare = this.spare.get(byteLength), entry = spare?.shift();
    if (!spare || !entry) return undefined;
    const [number, buffer] = entry;
    this.numbers.set(buffer, number);
    this.taken.push(number);
    if (this.readers.size > 0 && spare.length < STOCK / 2) this.tell(this.fill(byteLength, spare));
    return buffer;
  }

  /** A message has copies of what the program has, with the same memory. */
  noteCopies(originals: readonly SharedObject[], copies: readonly SharedObject[]): void {
    for (const [index, original] of originals.entries()) {
      const number = this.numbers.get(original), copy = copies[index];
      if (number !== undefined && copy) this.numbers.set(copy, number);
    }
  }

  open(send: Reader["send"]): ReadyWorker {
    for (const [length, spare] of this.spare) this.fill(length, spare);
    const buffers = Array.from(this.spare.values()).flat();
    const reader: Reader = { known: new Set(buffers.map(([number]) => number)), send };
    this.readers.add(reader);
    send({ buffers, forget: [] });
    return { use: objects => this.use(reader, objects), close: () => { this.readers.delete(reader); } };
  }

  private fill(length: number, spare: Entry[]): Entry[] {
    const added = Array.from({ length: STOCK - spare.length }, (): Entry => [this.nextNumber++, new NativeSharedArrayBuffer(length)]);
    spare.push(...added);
    return added;
  }

  private tell(buffers: readonly Entry[]): void {
    const old = this.taken.slice(0, -REMEMBERED);
    this.taken = this.taken.slice(-REMEMBERED);
    for (const { known, send } of this.readers) {
      const forget = old.filter(number => known.delete(number));
      for (const [number] of buffers) known.add(number);
      send({ buffers, forget });
    }
  }

  private use({ known }: Reader, objects: readonly SharedObject[]): readonly number[] | undefined {
    const numbers = objects.map(object => this.numbers.get(object));
    if (!numbers.every(number => number !== undefined && known.has(number))) return undefined;
    for (const number of numbers) known.delete(number as number);
    return numbers as number[];
  }
}

/** Puts a constructor in the place of the browser's that takes from the stock. What it answers is the browser's own. */
export function replaceConstructor(stock: Pick<ReadyStock, "take">): void {
  const Replaced: typeof SharedArrayBuffer = new Proxy(NativeSharedArrayBuffer, {
    construct(target, given: unknown[], newTarget) {
      const [length] = given;
      const isPlain = newTarget === Replaced && given.length === 1 && typeof length === "number";
      return (isPlain ? stock.take(length) : undefined) ?? Reflect.construct(target, given, newTarget) as SharedArrayBuffer;
    },
  });
  Object.defineProperty(NativeSharedArrayBuffer.prototype, "constructor", { value: Replaced, writable: true, configurable: true });
  Object.defineProperty(globalThis, "SharedArrayBuffer", { value: Replaced, writable: true, configurable: true });
}

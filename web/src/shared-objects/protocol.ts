/** What a Bun program and its page say to each other over the kernel's port. */

/** What JSON in a pipe can't carry, and only a page can hand from one Worker to another. */
export type SharedObject = SharedArrayBuffer | WebAssembly.Module | WebAssembly.Memory;

/** Stands for the parent where a worker has its process ID. The kernel gives no process this number. */
export const PARENT = 0;

export const Sent = {
  /** The first message: a word in which the page counts what it has got. */
  Counter: "counter",
  /** The objects of one message, for the parent or a worker. */
  Objects: "objects",
  /** Nothing more goes to this worker, and what waits for it is not needed. */
  Gone: "gone",
} as const;

export type FromProgram =
  | { readonly kind: typeof Sent.Counter; readonly word: SharedArrayBuffer }
  | { readonly kind: typeof Sent.Objects; readonly to: number; readonly objects: readonly SharedObject[] }
  | { readonly kind: typeof Sent.Gone; readonly worker: number };

export interface FromPage {
  readonly from: number;
  /** Those of the next message from there, or null when nothing more comes. */
  readonly objects: readonly SharedObject[] | null;
}

/** A program waits for the page before it has sent more than these without an answer. */
export const UNANSWERED_LIMIT = 64;

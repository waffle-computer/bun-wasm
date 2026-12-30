/** What a Bun program and its page say to each other over the kernel's port. */

/** What JSON in a pipe can't carry, and only a page can hand from one Worker to another. */
export type SharedObject = SharedArrayBuffer | WebAssembly.Module | WebAssembly.Memory;

/** Stands for the parent where a worker has its process ID. The kernel gives no process this number. */
export const PARENT = 0;

export const Sent = {
  /** The first message: a word in which the page counts what it has got. */
  Counter: "counter",
  /** This program is a worker, and not just any child of its parent. So it ends with that. */
  Worker: "worker",
  /** The objects of one message, for the parent or a worker. */
  Objects: "objects",
  /** Buffers that messages to this worker can name later (ready-buffers.ts). */
  Ready: "ready",
  /** Nothing more goes to this worker, and what waits for it is not needed. */
  Gone: "gone",
} as const;

export interface ReadyBuffers {
  /** Each with the number that a message says for it. */
  readonly buffers: readonly (readonly [number: number, buffer: SharedArrayBuffer])[];
  /** Numbers that no message will say any more. */
  readonly forget: readonly number[];
}

export type FromProgram =
  | { readonly kind: typeof Sent.Counter; readonly word: SharedArrayBuffer }
  | { readonly kind: typeof Sent.Worker }
  | { readonly kind: typeof Sent.Objects; readonly to: number; readonly objects: readonly SharedObject[] }
  | { readonly kind: typeof Sent.Ready; readonly to: number; readonly ready: ReadyBuffers }
  | { readonly kind: typeof Sent.Gone; readonly worker: number };

/** Of the next message from there, or null when nothing more comes. */
export type Bundle = readonly SharedObject[] | null;
export type FromPage =
  | { readonly from: number; readonly objects: Bundle }
  | { readonly from: number; readonly ready: ReadyBuffers };

/** A program waits for the page before it has sent more than these without an answer. */
export const UNANSWERED_LIMIT = 64;

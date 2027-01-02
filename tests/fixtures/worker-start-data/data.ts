export const MiB = 2 ** 20;
const STEP = 4093;
const mark = (at: number) => at % 251 + 1;

export interface Start {
  readonly name: string;
  readonly buffer?: ArrayBuffer;
  readonly text?: string;
  readonly port?: import("node:worker_threads").MessagePort;
  readonly flag?: Int32Array;
  /** How much its own worker gets. */
  readonly nested?: number;
}

/** Marks all over, and one on the last byte. */
export function bufferOf(size: number) {
  const bytes = new Uint8Array(new ArrayBuffer(size));
  for (let at = 0; at < size; at += STEP) bytes[at] = mark(at);
  bytes[size - 1] = 7;
  return bytes.buffer;
}
export function sizeOf(buffer: ArrayBuffer) {
  const bytes = new Uint8Array(buffer), { length } = bytes;
  for (let at = 0; at < length - 1; at += STEP) if (bytes[at] !== mark(at)) throw new Error(`Wrong at ${at}`);
  if (bytes[length - 1] !== 7) throw new Error("Wrong at the end");
  return length;
}

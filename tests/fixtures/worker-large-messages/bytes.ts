export const MiB = 2 ** 20;
const STEP = 4093;
const mark = (at: number) => at % 251 + 1;

export interface Task { readonly value?: string | ArrayBuffer; readonly wanted?: number }
export interface Reply { readonly value?: string | ArrayBuffer; readonly isWhole?: boolean; readonly refusal?: string }

/** Marks all over, and one on the last byte. */
export function bytesOf(size: number) {
  const bytes = new Uint8Array(new ArrayBuffer(size));
  for (let at = 0; at < size; at += STEP) bytes[at] = mark(at);
  bytes[size - 1] = 7;
  return bytes;
}
export function isWhole(value: unknown, size: number) {
  if (!(value instanceof ArrayBuffer) || value.byteLength !== size) return false;
  const bytes = new Uint8Array(value);
  for (let at = 0; at < size - 1; at += STEP) if (bytes[at] !== mark(at)) return false;
  return bytes[size - 1] === 7;
}

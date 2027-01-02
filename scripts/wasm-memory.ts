import { readUnsigned, SectionId, sections } from "./wasm-sections.ts";

const ImportKind = { Function: 0, Table: 1, Memory: 2, Global: 3, Tag: 4 } as const;
const LimitFlag = { Maximum: 1, Shared: 2 } as const;
const Origin = { Defined: "defined", Imported: "imported" } as const;

interface Cursor { readonly bytes: Uint8Array; at: number }
interface MemoryLimits {
  origin: typeof Origin[keyof typeof Origin];
  initial: number;
  shared: boolean;
  maximum: number | undefined;
}

function unsigned(cursor: Cursor): number {
  const { value, next } = readUnsigned(cursor.bytes, cursor.at);
  cursor.at = next;
  return value;
}

function skipName(cursor: Cursor): void {
  const size = unsigned(cursor);
  cursor.at += size;
}

function limits(cursor: Cursor) {
  const flags = unsigned(cursor);
  if (flags > (LimitFlag.Maximum | LimitFlag.Shared)) throw new TypeError("Unsupported memory or table limits");
  const initial = unsigned(cursor);
  const maximum = flags & LimitFlag.Maximum ? unsigned(cursor) : undefined;
  return { initial, maximum, shared: (flags & LimitFlag.Shared) !== 0 };
}

function readImport(cursor: Cursor, memories: MemoryLimits[]): void {
  skipName(cursor);
  skipName(cursor);
  const kind = cursor.bytes[cursor.at++];
  if (kind === undefined) throw new TypeError("Truncated Wasm import");
  switch (kind) {
    case ImportKind.Memory: memories.push({ origin: Origin.Imported, ...limits(cursor) }); return;
    case ImportKind.Function: unsigned(cursor); return;
    case ImportKind.Table: cursor.at++; limits(cursor); return;
    case ImportKind.Global: cursor.at += 2; return;
    case ImportKind.Tag: unsigned(cursor); unsigned(cursor); return;
    default: throw new TypeError(`Unsupported import kind ${kind}`);
  }
}

/** Read declared memories, including non-env imports and unexported definitions. */
export function wasmMemoryLimits(bytes: Uint8Array): readonly MemoryLimits[] {
  const memories: MemoryLimits[] = [];
  for (const { id, payload, end } of sections(bytes)) {
    if (id !== SectionId.Import && id !== SectionId.Memory) continue;
    const cursor = { bytes: bytes.subarray(payload, end), at: 0 };
    for (let count = unsigned(cursor); count > 0; count--) {
      if (id === SectionId.Import) readImport(cursor, memories);
      else memories.push({ origin: Origin.Defined, ...limits(cursor) });
    }
    if (cursor.at !== cursor.bytes.length) throw new TypeError("Invalid Wasm memory or import section");
  }
  return memories;
}

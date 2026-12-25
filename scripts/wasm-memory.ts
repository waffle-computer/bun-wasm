interface Cursor { readonly bytes: Uint8Array; at: number }

function readUnsigned(cursor: Cursor): number {
  let value = 0;
  for (let shift = 0; shift < 35; shift += 7) {
    const byte = cursor.bytes[cursor.at++];
    if (byte === undefined) throw new TypeError("Truncated Wasm module");
    value += (byte & 0x7f) * 2 ** shift;
    if (byte < 0x80) return value;
  }
  throw new TypeError("Invalid Wasm integer");
}

function readName(cursor: Cursor): string {
  const length = readUnsigned(cursor);
  cursor.at += length;
  return new TextDecoder("utf-8", { ignoreBOM: true }).decode(cursor.bytes.subarray(cursor.at - length, cursor.at));
}

function readMemoryLimits(cursor: Cursor): { initial: number; shared: boolean; maximum: number | undefined } {
  const flags = readUnsigned(cursor);
  if (flags > 3) throw new TypeError("Unsupported memory or table limits");
  const initial = readUnsigned(cursor);
  return { initial, shared: (flags & 2) !== 0, maximum: flags & 1 ? readUnsigned(cursor) : undefined };
}

/** Skip one non-memory import descriptor. */
function skipImport(cursor: Cursor, kind: number | undefined): void {
  if (kind === 0) readUnsigned(cursor);
  else if (kind === 1) {
    cursor.at++;
    readMemoryLimits(cursor);
  } else if (kind === 3) cursor.at += 2;
  else if (kind === 4) { readUnsigned(cursor); readUnsigned(cursor); }
  else throw new TypeError(`Unsupported import kind ${kind}`);
}

type MemoryLimits = ReturnType<typeof readMemoryLimits> & { origin: "defined" | "imported" };
function memoryDeclaration(cursor: Cursor, origin: MemoryLimits["origin"]): MemoryLimits {
  return { ...readMemoryLimits(cursor), origin };
}

function importedDeclarations(cursor: Cursor, declarations: MemoryLimits[]): void {
  for (let count = readUnsigned(cursor); count > 0; count--) {
    readName(cursor); readName(cursor);
    const kind = cursor.bytes[cursor.at++];
    if (kind === 2) declarations.push(memoryDeclaration(cursor, "imported"));
    else skipImport(cursor, kind);
  }
}

function definedDeclarations(cursor: Cursor, declarations: MemoryLimits[]): void {
  for (let count = readUnsigned(cursor); count > 0; count--) declarations.push(memoryDeclaration(cursor, "defined"));
}

/** Read all actual memories, including non-env imports and unexported definitions. */
export function wasmMemoryLimits(bytes: Uint8Array): readonly MemoryLimits[] {
  const declarations: MemoryLimits[] = [];
  forEachSection(bytes, (id, section) => {
    if (id === 2) importedDeclarations(section, declarations);
    if (id === 5) definedDeclarations(section, declarations);
  });
  return declarations;
}

function forEachSection(bytes: Uint8Array, visit: (id: number | undefined, section: Cursor) => void): void {
  const module: Cursor = { bytes, at: 8 };
  while (module.at < bytes.length) {
    const id = bytes[module.at++];
    const size = readUnsigned(module);
    const section: Cursor = { bytes: bytes.subarray(module.at, module.at + size), at: 0 };
    module.at += size;
    visit(id, section);
  }
}

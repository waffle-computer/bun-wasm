// Binary section framing shared by guest verification, memory probes and name stripping.
export const SectionId = { Custom: 0, Import: 2, Memory: 5 } as const;

interface Section { readonly id: number; readonly start: number; readonly payload: number; readonly end: number; readonly name: string | undefined }

export function readUnsigned(bytes: Uint8Array, at: number): { value: number; next: number } {
  let value = 0;
  for (let shift = 0; shift < 35; shift += 7) {
    const byte = bytes[at++];
    if (byte === undefined) throw new TypeError("Truncated Wasm integer");
    if (shift === 28 && byte > 0x0f) throw new TypeError("Invalid Wasm integer");
    value += (byte & 0x7f) * 2 ** shift;
    if (byte < 0x80) return { value, next: at };
  }
  throw new TypeError("Invalid Wasm integer");
}

export function sections(bytes: Uint8Array): Section[] {
  const magic = [0, 97, 115, 109, 1, 0, 0, 0];
  if (!magic.every((byte, index) => bytes[index] === byte)) throw new TypeError("Expected a Wasm version 1 module");
  const found: Section[] = [];
  let at = magic.length;
  while (at < bytes.length) {
    const start = at;
    const id = bytes[at++]!;
    const size = readUnsigned(bytes, at);
    const end = size.next + size.value;
    if (end > bytes.length) throw new TypeError("Truncated Wasm section");
    let name: string | undefined;
    if (id === SectionId.Custom) {
      const length = readUnsigned(bytes, size.next);
      if (length.next + length.value > end) throw new TypeError("Truncated Wasm custom section name");
      name = new TextDecoder("utf-8", { ignoreBOM: true, fatal: true }).decode(bytes.subarray(length.next, length.next + length.value));
    }
    found.push({ id, start, payload: size.next, end, name });
    at = end;
  }
  return found;
}

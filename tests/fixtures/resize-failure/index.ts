export {};

function require(condition: boolean, message: string): void {
  if (!condition) throw new Error(message);
}

function rejects(action: () => void): void {
  try {
    action();
  } catch (error) {
    if (error instanceof Error) return;
    throw error;
  }
  throw new Error("Expected allocation rejection");
}

const buffer = new ArrayBuffer(16, { maxByteLength: 65537 });
const view = new Uint8Array(buffer);
view.set([1, 2, 3, 4]);
rejects(() => buffer.resize(65538));
require(buffer.byteLength === 16 && view[3] === 4, "Failed resize changed existing storage");
rejects(() => buffer.transfer(-1));
require(buffer.byteLength === 16 && view[3] === 4, "Failed transfer detached or changed existing storage");
buffer.resize(65537);
require(view.length === 65537 && view[65536] === 0 && view[0] === 1, "Growth after allocation rejection failed");

rejects(() => buffer.transferToFixedLength(-1));
require(buffer.byteLength === 65537 && view[0] === 1, "Failed fixed transfer detached the buffer");

console.log("Invalid lengths preserve resizable backing");

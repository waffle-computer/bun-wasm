// A length or an offset of 2^32 and more keeps its value. A 32-bit engine must refuse it, and none may cut it to its low bits.
import assert from "node:assert/strict";

/** How large an array may be differs between engines. */
function wholeOrRefused<Size extends "length" | "byteLength">(make: () => Readonly<Record<Size, number>>, size: Size, length: number) {
  let made: Readonly<Record<Size, number>>;
  try {
    made = make();
  } catch (error) {
    assert(error instanceof RangeError);
    return;
  }
  assert.equal(made[size], length);
}

for (const Constructor of [Uint8Array, Int8Array, Uint8ClampedArray, Uint16Array, Int16Array, Uint32Array, Int32Array, Float16Array, Float32Array, Float64Array, BigInt64Array, BigUint64Array]) {
  assert.throws(() => new Constructor(2 ** 53), RangeError);
  assert.equal(new Constructor(3.9).length, 3);
  assert.equal(new Constructor(NaN).length, 0);
  assert.equal(new Constructor(-0).length, 0);
  console.log("pass", Constructor.name);
}

wholeOrRefused(() => new Uint8Array(2 ** 32), "length", 2 ** 32);
wholeOrRefused(() => new Uint8Array(2 ** 32 + 1), "length", 2 ** 32 + 1);
wholeOrRefused(() => Buffer.allocUnsafe(2 ** 32 + 1), "length", 2 ** 32 + 1);
console.log("pass whole length or none");

const fixed = () => new ArrayBuffer(8);
assert.throws(() => new Uint8Array(fixed(), 2 ** 32), RangeError);
assert.throws(() => new Uint8Array(fixed(), 2 ** 32 + 8), RangeError);
assert.throws(() => new Uint8Array(fixed(), 0, 2 ** 32 + 1), RangeError);
assert.throws(() => new Float64Array(fixed(), 0, 2 ** 32), RangeError);
assert.throws(() => new Uint16Array(fixed(), 2 ** 32 + 1), RangeError);
assert.throws(() => new Uint16Array(new ArrayBuffer(9), 2 ** 32), RangeError);
assert.throws(() => new Uint8Array(new ArrayBuffer(8, { maxByteLength: 16 }), 2 ** 32), RangeError);
assert.throws(() => new Uint8Array(new ArrayBuffer(8, { maxByteLength: 16 }), 0, 2 ** 32 + 1), RangeError);
const detached = fixed();
detached.transfer();
assert.throws(() => new Uint8Array(detached, 2 ** 32), TypeError);
assert.equal(new Uint8Array(fixed(), 8).length, 0);
assert.equal(new Uint8Array(fixed(), 2, 3).length, 3);
console.log("pass typed array buffer offset and length");

assert.throws(() => new DataView(fixed(), 2 ** 32), RangeError);
assert.throws(() => new DataView(fixed(), 0, 2 ** 32 + 1), RangeError);
assert.throws(() => new DataView(fixed(), 2 ** 32, 1), RangeError);
assert.equal(new DataView(fixed(), 2, 3).byteLength, 3);
console.log("pass DataView offset and length");

assert.equal(new Uint8Array({ length: 2, 0: 7, 1: 9 })[1], 9);
for (const length of [2 ** 32, 2 ** 32 + 1]) {
  const target = new Uint8Array(1);
  assert.throws(() => target.set({ length, 0: 5 }), RangeError);
  assert.equal(target[0], 0);
}
const target = new Uint8Array(1);
target.set({ length: 1, 0: 5 });
assert.equal(target[0], 5);
console.log("pass set from array-like length");

assert.equal(fixed().transfer(3).byteLength, 3);
/** Has that length already where it may be so large, so that no engine fills 4 GiB. */
function large(): ArrayBuffer {
  try {
    return new ArrayBuffer(2 ** 32 + 1);
  } catch (error) {
    assert(error instanceof RangeError);
    return fixed();
  }
}
wholeOrRefused(() => large().transfer(2 ** 32 + 1), "byteLength", 2 ** 32 + 1);
wholeOrRefused(() => large().transferToFixedLength(2 ** 32 + 1), "byteLength", 2 ** 32 + 1);
assert.throws(() => fixed().transfer(2 ** 53), RangeError);
assert.throws(() => fixed().transferToFixedLength(2 ** 53), RangeError);
console.log("pass ArrayBuffer transfer length");

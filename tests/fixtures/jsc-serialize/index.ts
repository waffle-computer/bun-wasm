// bun:jsc and node:v8 read what they wrote, whichever kind of memory holds it.
import { deserialize, serialize } from "bun:jsc";
import * as v8 from "node:v8";

const value = { id: 123, list: [1, , 3], map: new Map([["a", new Date(0)]]), bytes: new Uint8Array([1, 2]), big: 5n };
const show = (read: () => unknown) => {
  try {
    console.log(Bun.inspect(read(), { compact: true }));
  } catch (error) {
    console.log((error as Error).name, (error as Error).message);
  }
};
const shared = serialize(value);
const buffer = serialize(value, { binaryType: "nodebuffer" });
console.log(shared instanceof SharedArrayBuffer, Buffer.isBuffer(buffer));
show(() => deserialize(shared));
show(() => deserialize(buffer));
show(() => v8.deserialize(v8.serialize(value)));
show(() => v8.deserialize(new Uint8Array(shared) as never));
show(() => deserialize(new Uint8Array(buffer).buffer));
for (const wrong of [new SharedArrayBuffer(4), new ArrayBuffer(0), "text", {}, undefined]) show(() => deserialize(wrong as never));

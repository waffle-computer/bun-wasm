import assert from "node:assert/strict";
import fs from "node:fs";

const path = "tail.txt";
fs.writeFileSync(path, "abcdef");
const fd = fs.openSync(path, "r");
try {
  const prefix = Buffer.alloc(3);
  assert.equal(fs.readSync(fd, prefix), 3);
  assert.equal(prefix.toString(), "abc");
  const target = Buffer.alloc(65536, 46);
  assert.equal(fs.readSync(fd, target, 0, target.length, 5), 1);
  assert.equal(target[0], 102);
  assert.equal(target[1], 46);
  assert.equal(fs.readSync(fd, target, 0, target.length, 99), 0);
  assert.equal(fs.readFileSync(fd, "utf8"), "def");
  assert.equal(fs.readFileSync(fd).length, 0);
} finally { fs.closeSync(fd); }

const streamFd = fs.openSync(path, "r");
try {
  fs.readSync(streamFd, Buffer.alloc(3));
  const positioned = fs.createReadStream(path, { fd: streamFd, start: 5, autoClose: false });
  const chunks: Buffer[] = [];
  for await (const chunk of positioned) chunks.push(Buffer.from(chunk));
  assert.equal(Buffer.concat(chunks).toString(), "f");
  assert.equal(positioned.bytesRead, 1);
  assert.equal(fs.readFileSync(streamFd, "utf8"), "def");
} finally { fs.closeSync(streamFd); }

fs.writeFileSync("empty.txt", "");
const empty = fs.openSync("empty.txt", "r");
try { assert.equal(fs.readFileSync(empty).length, 0); }
finally { fs.closeSync(empty); }
const writeonly = fs.openSync("empty.txt", "w");
try { assert.throws(() => fs.readSync(writeonly, Buffer.alloc(65536)), { code: "EBADF" }); }
finally { fs.closeSync(writeonly); }
assert.throws(() => fs.readFileSync(2147483647), { code: "EBADF" });
console.log("regular tail, EOF, stream position and descriptor errors passed");

// Exercise both the cursor and positional paths across multiple native reads.
const piece = 1 << 20;
const data = Buffer.alloc(4 * piece);
for (let i = 0; i < data.length; i++) data[i] = i % 251;
fs.writeFileSync(path, data);
const input = fs.openSync(path, "r");
try {
  const target = Buffer.alloc(data.length + 5, 0x9d);
  assert.equal(fs.readSync(input, target, 0, target.length, 0), data.length);
  assert(target.subarray(0, data.length).equals(data));
  assert(target.subarray(data.length).every(value => value === 0x9d));
  const cursor = Buffer.alloc(2 * piece);
  for (const offset of [0, cursor.length]) {
    assert.equal(fs.readSync(input, cursor, 0, cursor.length, null), cursor.length);
    assert(cursor.equals(data.subarray(offset, offset + cursor.length)));
  }
  let synchronous = true;
  const done = new Promise<void>((resolve, reject) => {
    fs.read(input, target, 0, data.length, piece, (error, count, returned) => {
      if (error) return reject(error);
      assert.equal(synchronous, false);
      assert.equal(returned, target);
      assert.equal(count, data.length - piece);
      assert(target.subarray(0, count).equals(data.subarray(piece)));
      resolve();
    });
  });
  synchronous = false;
  await done;
  const view = new DataView(target.buffer, target.byteOffset + 7, piece + 3);
  assert.equal(fs.readSync(input, view, 0, view.byteLength, 2 * piece), view.byteLength);
  assert(target.subarray(7, 7 + view.byteLength).equals(data.subarray(2 * piece, 3 * piece + 3)));
} finally { fs.closeSync(input); }

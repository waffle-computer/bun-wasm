// What a post takes along is given away when it is sent, and not when the post throws. A port that nobody gets is closed.
import { deepEqual, equal, throws } from "node:assert/strict";
import { once } from "node:events";
import { MessageChannel, Worker } from "node:worker_threads";

const worker = new Worker(new URL("./worker.ts", import.meta.url));
/** Its bytes belong to a memory, and that shows only when they are transferred. */
const memory = new WebAssembly.Memory({ initial: 1, maximum: 2 });
const attached = "toResizableBuffer" in memory ? (memory.toResizableBuffer as () => ArrayBuffer)() : memory.buffer;
const shared = new Int32Array(new SharedArrayBuffer(16));

const kept = new MessageChannel(), plain = new ArrayBuffer(8);
throws(() => worker.postMessage({ name: "refused", shared, plain, attached, port: kept.port2 }, [plain, attached, kept.port2]));
equal(plain.byteLength, 8);
worker.postMessage({ name: "sent", shared, plain, port: kept.port2 }, [plain, kept.port2]);
worker.postMessage({ name: "next" });
const [answer] = await once(kept.port1, "message");
deepEqual(answer, ["sent", "next"]);
equal(shared[0], 1);
equal(plain.byteLength, 0);
kept.port1.close();
console.log("a post that throws sends nothing, and the next ones come: pass");

const unread = new MessageChannel(), waiting = new MessageChannel();
const ends = Promise.all([once(unread.port1, "close"), once(waiting.port1, "close")]);
unread.port1.postMessage({ shared, port: waiting.port2 }, [waiting.port2]);
worker.postMessage({ name: "close" });
// The worker has closed its port when this one comes, or closes it without reading it.
await once(worker, "message");
worker.postMessage({ name: "unread", shared, port: unread.port2 }, [unread.port2]);
await ends;
console.log("a port that nobody gets is closed, with those that wait in it: pass");

const over = new MessageChannel(), late = new MessageChannel(), bytes = new ArrayBuffer(8);
const isLate = once(late.port1, "close");
over.port1.close();
over.port1.postMessage({ bytes, port: late.port2 }, [bytes, late.port2]);
equal(bytes.byteLength, 0);
await isLate;
const loop = new MessageChannel(), taken = new ArrayBuffer(8);
loop.port1.close();
loop.port1.postMessage("its own other end", [loop.port2, taken]);
equal(taken.byteLength, 0);
console.log("a post through a closed port gives away what it takes along: pass");
await worker.terminate();

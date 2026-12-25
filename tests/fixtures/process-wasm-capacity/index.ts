import { linearMemoryBytes } from "bun:internal-for-testing";

const capacity = linearMemoryBytes();
console.log("capacity is positive bytes", capacity > 0 && Number.isSafeInteger(capacity));
console.log("capacity is page aligned", capacity % 65536 === 0);
console.log("rss is the linear memory", process.memoryUsage().rss === linearMemoryBytes() && process.memoryUsage.rss() >= capacity);

const buffer = new Uint8Array(1024 * 1024);
buffer[buffer.length - 1] = 42;
console.log("capacity does not shrink", linearMemoryBytes() >= capacity);
console.log("buffer remains usable", buffer[buffer.length - 1] === 42);

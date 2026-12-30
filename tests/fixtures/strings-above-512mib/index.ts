import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { bunStringRoundTrip, linearMemoryBytes } from "bun:internal-for-testing";

const MiB = 2 ** 20;
const BOUNDARY = 2 ** 29;
const sources = ["latin1", "utf8", "utf16"].map((name) => `./src/${name}.ts`);
const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

async function outputs(): Promise<string[]> {
  const transpiler = new Bun.Transpiler({ loader: "ts" });
  const transpiled = await Promise.all(sources.map(async (path) => transpiler.transformSync(await Bun.file(path).text())));
  const built = await Bun.build({ entrypoints: ["./src/entry.ts"], target: "browser" });
  if (!built.success) throw new AggregateError(built.logs, "build failed");
  return transpiled.concat(await Promise.all(built.outputs.map((output) => output.text())));
}

const before = await outputs();

// A database in the guest keeps the allocations live in Wasm memory. Worker buffers
// occupy the browser heap and cannot exercise encoded pointers at high addresses.
const ballast = new Database(":memory:");
ballast.run("CREATE TABLE ballast (data BLOB)");
const insert = ballast.query("INSERT INTO ballast VALUES (zeroblob(?))");
let blocks = 0;
while (linearMemoryBytes() < 560 * MiB) {
  if (blocks >= 560) throw new Error("SQLite did not fill the guest memory");
  insert.run(MiB);
  blocks++;
}
console.log("memory above 512 MiB", linearMemoryBytes() > 512 * MiB);

// Each payload is larger than any hole left below the ballast, so Bun's String is built over
// fresh memory past it and decoded through EncodedSlice there.
const size = 17 * MiB;
const payloads = {
  latin1: Buffer.from("café crème ".repeat(size / 11 + 1), "latin1"),
  utf8: Buffer.from("東京 ✓ café ".repeat(size / 16 + 1), "utf8"),
  utf16le: Buffer.from("🦊é".repeat(size / 6 + 1), "utf16le"),
};
for (const [encoding, bytes] of Object.entries(payloads)) {
  const result = bunStringRoundTrip(bytes, encoding);
  console.log(encoding, "above 512 MiB", result.address >= BOUNDARY, "identical", digest(result.bytes) === digest(bytes));
}

const after = await outputs();
console.log("outputs", after.length, "identical", after.every((text, index) => text === before[index]));
const rows = ballast.query("SELECT count(*) AS n FROM ballast WHERE length(data) = ?").get(MiB) as { n: number };
console.log("ballast intact", rows.n === blocks);
ballast.close();

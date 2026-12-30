import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { maxMemoryBytes, parseMaxMemory } from "../../scripts/max-memory";
import { wasmMemoryLimits } from "../../scripts/wasm-memory";

const read = (path: string) => readFileSync(new URL("../../" + path, import.meta.url), "utf8");

test("the guest memory maximum is 1 GiB", () => {
  expect(maxMemoryBytes()).toBe(1073741824);
});

test("the authority is one line of decimal bytes, a page multiple in (0, 2 GiB]", () => {
  expect(parseMaxMemory("65536\n")).toBe(65536);
  expect(parseMaxMemory("2147483648\n")).toBe(2147483648);
  for (const text of ["", "\n", "1073741824", "1073741824\n\n", " 1073741824\n", "0x40000000\n", "1e9\n", "-65536\n",
    "0\n", "65535\n", "1073741825\n", "2147549184\n", "4294967296\n"]) {
    expect(() => parseMaxMemory(text)).toThrow(/max-memory\.txt/);
  }
});

test("every consumer reads the authority", () => {
  for (const path of ["crates/bunwasm-cli/build.rs", "crates/bunwasm-build/build.rs", "crates/bunwasm-tools/build.rs", "crates/bunwasm-pm/build.rs"]) {
    expect(read(path)).toContain("max_memory::MAX_MEMORY_BYTES");
  }
});

test("the high-address fixture stops on the guest linear memory", () => {
  const fixture = read("tests/fixtures/strings-above-512mib/index.ts");
  expect(fixture).not.toMatch(/memoryUsage\(\)\.rss\s*[<>]/);
  expect(fixture).toContain("while (linearMemoryBytes() < 560 * MiB)");
  expect(read("crates/bunwasm-runtime/src/natives.rs")).toContain('t.add("linearMemoryBytes"');
  expect(read("crates/bunwasm-runtime/src/js/builtins.js")).toContain("linearMemoryBytes: () => native.linearMemoryBytes()");
});

const leb = (value: number): number[] => value < 0x80 ? [value] : [(value & 0x7f) | 0x80].concat(leb(value >>> 7));
const section = (id: number, payload: number[]) => [id].concat(leb(payload.length), payload);
const name = (text: string) => leb(text.length).concat(Array.from(new TextEncoder().encode(text)));
const module = (...sections: number[][]) => Uint8Array.from([0, 97, 115, 109, 1, 0, 0, 0].concat(...sections));

test("guest linkers never hardcode their memory limit", () => {
  const result = Bun.spawnSync(["git", "grep", "-El", "--", "--max-memory=[0-9]|MAX_PAGES: u64 = [0-9]", "crates", "scripts"]);
  expect(result.stderr.toString()).toBe("");
  expect(result.stdout.toString()).toBe("");
  expect(result.exitCode).toBe(1);
});

test("memory inspection covers defined and imported memories", () => {
  const pages = maxMemoryBytes() / 65536;
  const defined = module(section(5, [1, 1, 1].concat(leb(pages))));
  const imported = module(section(2, [1].concat(name("env"), name("memory"), [2, 3, 1], leb(pages))));
  for (const bytes of [defined, imported]) expect(WebAssembly.validate(bytes)).toBe(true);
  expect(wasmMemoryLimits(defined)).toEqual([{ origin: "defined", initial: 1, maximum: pages, shared: false }]);
  expect(wasmMemoryLimits(imported)).toEqual([{ origin: "imported", initial: 1, maximum: pages, shared: true }]);
  expect(wasmMemoryLimits(module(section(5, [1, 0, 1])))[0]?.maximum).toBeUndefined();
  expect(wasmMemoryLimits(module())).toEqual([]);
});

test("memory inspection rejects malformed section framing and reads past non-memory imports", () => {
  const functionImport = name("api").concat(name("call"), [0, 0]);
  const memoryImport = name("other").concat(name("heap"), [2, 1, 1, 2]);
  const bytes = module(section(2, [2].concat(functionImport, memoryImport)));
  expect(wasmMemoryLimits(bytes)).toEqual([{ origin: "imported", initial: 1, maximum: 2, shared: false }]);
  expect(() => wasmMemoryLimits(module(section(2, [1, 0, 0])))).toThrow(/Truncated Wasm import/);
  expect(() => wasmMemoryLimits(bytes.subarray(0, bytes.length - 1))).toThrow(/Truncated Wasm section/);
  expect(() => wasmMemoryLimits(module(section(5, [1, 0, 0x80, 0x80, 0x80, 0x80, 0x10])))).toThrow(/Invalid Wasm integer/);
  expect(() => wasmMemoryLimits(module(section(5, [1, 0, 0x80]), section(6, [0])))).toThrow(/Truncated Wasm integer/);
});

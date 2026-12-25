import { readFileSync } from "node:fs";

export function fixture(name: string) {
  return new WebAssembly.Module(readFileSync("./" + name + ".wasm"));
}

export function check(condition: unknown, message: string) {
  if (!condition) throw new Error(message);
}

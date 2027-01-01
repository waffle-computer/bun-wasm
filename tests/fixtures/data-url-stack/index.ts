/** The frames of a module from a `data:` URL name the address, with the lines and columns of what it holds. */
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const base64 = (code: string) => `data:text/javascript;base64,${btoa(code)}`;
const frame = (stack: string) => stack.split("\n")[1].trim();

const module = await import(base64("export const fail = () => {\n  return new Error('here').stack;\n}"));
console.log(frame(module.fail()));
const common = require(base64("exports.fail = function fail() {\n  return new Error('here').stack;\n}"));
console.log(frame(common.fail()));
const plain = await import("data:text/javascript,export function fail(a, b) { return new Error('#1?')['stack'] }");
console.log(frame(plain.fail()));

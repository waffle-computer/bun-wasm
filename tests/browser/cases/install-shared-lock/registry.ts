// A registry with packages that have a program per platform, and the WebAssembly builds of them.
import { crc32 } from "node:zlib";

const PORT = 4874;
const at = `http://127.0.0.1:${PORT}`;
interface Published { readonly name: string; readonly version: string; readonly code: string; readonly [field: string]: unknown }

/** What `require` gives: whether this computer can run it. */
const native = 'module.exports = process.arch === "wasm32" ? "cannot run" : "runs";\n';
const wasm = 'module.exports = process.arch === "wasm32" ? "runs" : "is for a page";\n';
const loader = (scope: string, wasmBinding: string): string =>
  `module.exports = require(process.arch === "wasm32" ? "${scope}${wasmBinding}" : "${scope}linux-x64");\n`;
const linux = { os: ["linux"], cpu: ["x64"] };

const packages: Published[] = ["0.1.0", "0.2.0"].flatMap((version): Published[] => [
  { name: "esbuild", version, optionalDependencies: { "@esbuild/linux-x64": version }, scripts: { postinstall: "exit 1" }, code: native },
  { name: "@esbuild/linux-x64", version, ...linux, code: native },
  { name: "esbuild-wasm", version, code: wasm },
]).concat([
  { name: "lightningcss", version: "1.0.0", optionalDependencies: { "lightningcss-linux-x64": "1.0.0" }, code: native },
  { name: "lightningcss-linux-x64", version: "1.0.0", ...linux, code: native },
  { name: "lightningcss-wasm", version: "1.0.0", dependencies: { "napi-wasm": "^1.0.0" }, code: 'require("napi-wasm");\n' + wasm },
  { name: "napi-wasm", version: "1.0.0", code: wasm },
  // Lists its binding for WebAssembly.
  { name: "rolldown", version: "1.0.0", optionalDependencies: { "@rolldown/binding-linux-x64": "1.0.0", "@rolldown/binding-wasm32-wasi": "1.0.0" }, code: loader("@rolldown/binding-", "wasm32-wasi") },
  { name: "@rolldown/binding-linux-x64", version: "1.0.0", ...linux, code: native },
  { name: "@rolldown/binding-wasm32-wasi", version: "1.0.0", cpu: ["wasm32"], dependencies: { helper: "^1.0.0" }, code: 'require("helper");\n' + wasm },
  { name: "helper", version: "1.0.0", code: wasm },
  // Doesn't.
  { name: "next", version: "16.0.0", optionalDependencies: { "@next/swc-linux-x64": "16.0.0" }, code: loader("@next/swc-", "wasm-nodejs") },
  { name: "@next/swc-linux-x64", version: "16.0.0", ...linux, code: native },
  { name: "@next/swc-wasm-nodejs", version: "16.0.0", code: wasm },
  { name: "tool", version: "1.0.0", dependencies: { esbuild: "^0.1.0" }, code: 'module.exports = require("esbuild");\n' },
  // Bun on Linux ignores `wasm32` in these lists.
  { name: "for-wasm32", version: "1.0.0", cpu: ["wasm32"], code: wasm },
  { name: "for-wasm32-and-x64", version: "1.0.0", cpu: ["wasm32", "x64"], code: 'module.exports = "runs";\n' },
  { name: "for-wasm32-not-x64", version: "1.0.0", cpu: ["wasm32", "!x64"], code: wasm },
  { name: "for-any-and-wasm32", version: "1.0.0", cpu: ["any", "wasm32"], code: wasm },
  { name: "not-for-wasm32", version: "1.0.0", cpu: ["riscv64"], code: native },
]);

/** The same bytes from every build of Bun, so that a lockfile fits all of them. */
function gzip(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const file = Buffer.alloc(10 + 5 + bytes.length + 8);
  file.set([0x1f, 0x8b, 8, 0, 0, 0, 0, 0, 0, 0xff, 1]);
  file.writeUInt16LE(bytes.length, 11);
  file.writeUInt16LE(bytes.length ^ 0xffff, 13);
  file.set(bytes, 15);
  file.writeUInt32LE(crc32(bytes), 15 + bytes.length);
  file.writeUInt32LE(bytes.length, 19 + bytes.length);
  return new Uint8Array(file);
}

function tarEntry(name: string, text: string): Buffer {
  const head = Buffer.alloc(512);
  head.write(`package/${name}`, 0);
  head.write("0000644\0" + "0000000\0" + "0000000\0" + text.length.toString(8).padStart(11, "0") + "\0" + "00000000000\0" + " ".repeat(8) + "0", 100);
  head.write("ustar\0" + "00", 257);
  head.write(head.reduce((sum, byte) => sum + byte, 0).toString(8).padStart(6, "0") + "\0 ", 148);
  return Buffer.concat([head, Buffer.from(text.padEnd(Math.ceil(text.length / 512) * 512, "\0"))]);
}

const archives = new Map<string, Uint8Array<ArrayBuffer>>();
interface Document { readonly name: string; readonly "dist-tags": { latest: string }; readonly versions: Record<string, unknown>; readonly time: Record<string, string> }
const documents = new Map<string, Document>();
function publish({ code, ...manifest }: Published, hasDigest = true): void {
  const { name, version } = manifest;
  const archive = gzip(Buffer.concat([tarEntry("package.json", JSON.stringify(manifest)), tarEntry("index.js", code), Buffer.alloc(1024)]));
  const path = `/${name}/-/${name.split("/").at(-1)}-${version}.tgz`;
  archives.set(path, archive);
  const integrity = `sha512-${new Bun.CryptoHasher("sha512").update(archive).digest("base64")}`;
  const document = documents.get(name) ?? { name, "dist-tags": { latest: version }, versions: {}, time: {} };
  document["dist-tags"].latest = version;
  document.versions[version] = { ...manifest, dist: { tarball: at + path, ...(hasDigest && { integrity }) } };
  document.time[version] = "2026-01-01T00:00:00.000Z";
  documents.set(name, document);
}
for (const published of packages) publish(published);

/** The package that the registry has no answer about. */
let hidden = "";
/** Longer than the rest of an install takes. What needs the hidden package comes this late. */
const LATE_MS = 300;
/** The packages that the registry fails to answer about. */
let fails = (_name: string): boolean => false;
let requests = 0;
/** What the script asks for between two installs. */
const orders: Record<string, () => string> = {
  "/requests": () => {
    const count = requests;
    requests = 0;
    return `${count}\n`;
  },
  "/newer": () => {
    publish({ name: "napi-wasm", version: "1.1.0", code: wasm });
    return "";
  },
  "/no-digest": () => {
    publish({ name: "esbuild-wasm", version: "0.1.0", code: `${wasm}// Other bytes without a digest.\n` }, false);
    return "";
  },
  "/without-build": () => {
    publish({ name: "esbuild", version: "0.3.0", code: native });
    return "";
  },
  "/hide-for-wasm32": () => {
    hidden = "for-wasm32";
    return "";
  },
  "/hide-napi-wasm": () => {
    hidden = "napi-wasm";
    return "";
  },
  "/hide-nothing": () => {
    hidden = "";
    fails = () => false;
    return "";
  },
  "/fail-napi-wasm": () => {
    fails = name => name === "napi-wasm";
    return "";
  },
  "/other-lightningcss-wasm": () => {
    publish({ name: "lightningcss-wasm", version: "1.0.0", dependencies: { "napi-wasm": "^1.0.0" }, code: `require("napi-wasm");\n${wasm}// Other bytes with their own digest.\n` });
    return "";
  },
  "/fail": () => {
    fails = () => true;
    return "";
  },
  "/young-napi-wasm": () => {
    documents.get("napi-wasm")!.time["1.0.0"] = new Date().toISOString();
    return "";
  },
  "/new-helper": () => {
    publish({ name: "helper", version: "1.0.0", code: 'module.exports = "is new";\n' });
    return "";
  },
};
Bun.serve({
  port: PORT,
  hostname: "127.0.0.1",
  async fetch({ url }) {
    const path = decodeURIComponent(new URL(url).pathname);
    const order = orders[path];
    if (order) return new Response(order());
    requests++;
    const archive = archives.get(path);
    if (archive && hidden === "napi-wasm" && path.startsWith("/lightningcss-wasm/")) await Bun.sleep(LATE_MS);
    if (archive) return new Response(archive);
    if (fails(path.slice(1))) return new Response("no answer", { status: 500 });
    const document = documents.get(path.slice(1));
    return document && document.name !== hidden ? Response.json(document) : new Response("no such package", { status: 404 });
  },
});
await Bun.write("up", "1");

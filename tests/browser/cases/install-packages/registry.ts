// A registry with two packages, one of which needs the other.
import fs from "node:fs";
const at = "http://127.0.0.1:4873";
const packages = [
  { name: "one", version: "1.2.3", dependencies: { two: "^2.0.0" }, code: 'module.exports = "one and " + require("two");\n' },
  { name: "two", version: "2.0.1", bin: { "say-two": "say.js" }, code: 'module.exports = "two";\n' },
];
const answers = new Map<string, string | Uint8Array<ArrayBuffer>>();
for (const { code, ...manifest } of packages) {
  const folder = `/made/${manifest.name}`;
  fs.mkdirSync(`${folder}/package`, { recursive: true });
  fs.writeFileSync(`${folder}/package/package.json`, JSON.stringify(manifest));
  fs.writeFileSync(`${folder}/package/index.js`, code);
  fs.writeFileSync(`${folder}/package/say.js`, '#!/usr/bin/env bun\nconsole.log("two says", process.argv.length);\n');
  const archive = Bun.gzipSync(new Uint8Array(Bun.spawnSync(["tar", "-cf", "-", "package"], { cwd: folder }).stdout));
  const integrity = `sha512-${new Bun.CryptoHasher("sha512").update(archive).digest("base64")}`;
  const path = `/${manifest.name}/-/${manifest.name}-${manifest.version}.tgz`;
  const versions = { [manifest.version]: { ...manifest, dist: { tarball: at + path, integrity } } };
  answers.set(path, archive);
  answers.set(`/${manifest.name}`, JSON.stringify({ name: manifest.name, "dist-tags": { latest: manifest.version }, versions }));
}
Bun.serve({
  port: 4873,
  hostname: "127.0.0.1",
  fetch(request) {
    const answer = answers.get(new URL(request.url).pathname);
    return answer === undefined ? new Response("no such package", { status: 404 }) : new Response(answer);
  },
});
fs.writeFileSync("/up", "1");

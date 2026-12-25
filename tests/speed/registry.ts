/** A small npm registry on this computer: 60 packages with 20 files each. */
import { REGISTRY_HOST } from "./contract.ts";

const FILES = 20;
const NOT_FOUND = 404;
export const packages: readonly string[] = Array.from({ length: 60 }, (_, i) => `speed-package-${i}`);
const HEADERS = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "cross-origin-resource-policy": "cross-origin" };

async function tarball(name: string): Promise<Uint8Array<ArrayBuffer>> {
  const files = Array.from({ length: FILES }, (_, i) => [`package/lib/file${i}.js`, `exports.name = "${name}/${i}";\n${`// ${name} ${i}\n`.repeat(80)}`] as const);
  const manifest = ["package/package.json", JSON.stringify({ name, version: "1.0.0", main: "lib/file0.js" })] as const;
  return new Bun.Archive(Object.fromEntries([manifest].concat(files)), { compress: "gzip" }).bytes();
}
const integrity = (bytes: Uint8Array<ArrayBuffer>): string => `sha512-${new Bun.CryptoHasher("sha512").update(bytes).digest("base64")}`;

export interface Registry { readonly url: string; stop(): void }
/** Programs in the page reach it as `REGISTRY_HOST`: `127.0.0.1` is the page's own system for them. */
export function serveRegistry(): Registry {
  const tarballs = new Map(packages.map(name => [name, tarball(name)]));
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(request) {
      const [, name = "", rest] = new URL(request.url).pathname.split("/");
      const bytes = await tarballs.get(name);
      if (!bytes) return new Response(null, { status: NOT_FOUND, headers: HEADERS });
      if (rest) return new Response(bytes, { headers: HEADERS });
      const dist = { tarball: `${url}${name}/${name}-1.0.0.tgz`, integrity: integrity(bytes) };
      return Response.json({ name, "dist-tags": { latest: "1.0.0" }, versions: { "1.0.0": { name, version: "1.0.0", dist } } }, { headers: HEADERS });
    },
  });
  const url = `http://${REGISTRY_HOST}:${server.port}/`;
  return { url, stop: () => void server.stop(true) };
}

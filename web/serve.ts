// Local preview of web/dist. Sends COOP/COEP so the page is cross-origin isolated
// (SharedArrayBuffer + Atomics.wait for sleeps). ISOLATE=0 previews the busy-wait fallback.
// ROOT=<dir> serves another build (the sandbox: `ROOT=dist bun ../web/serve.ts`).
// Cache-Control follows the build's _headers, as on Cloudflare. The runner's policy names the address of the request.
// LATENCY_MS=<n> delays every response by n milliseconds, to measure what network round trips cost a remote user.
// TLS_CERT=<pem> TLS_KEY=<pem> serves HTTPS: browsers offer Brotli only there, so plain HTTP gets gzip.
// Preview origins (docs/preview-origins.md): a request whose Host is `<id>-<port>-pv.<domain>` gets
// the preview host's files from <root>/__preview-origin instead of the app. The domain is
// `localhost:<port>` unless PREVIEW_ORIGIN_HOST names another host (a `.test` name in tests), and
// PREVIEW_IDE_HOSTS adds IDE hosts to the two loopback ones allowed to frame a preview.
// PREVIEW_PUBLIC_PORT names the port browsers reach this server on when it is not the bound one.
import { existsSync, readFileSync } from "node:fs";
import { join, normalize, resolve } from "node:path";
import { brotliDecompressSync } from "node:zlib";
import { acceptedEncodings, type Encoding } from "../scripts/accept-encoding";
import { runnerHeaders } from "../scripts/runner-policy";
import { navigationServerListening, navigationServerLog } from "./navigation-server-log";
import { handlePreviewOriginRequest } from "./src/preview-origin/host";

const root = process.env.ROOT ? resolve(process.env.ROOT) : join(import.meta.dir, "dist");
const isolate = process.env.ISOLATE !== "0";
const port = Number(process.env.PORT ?? 4173);
const latency = Number(process.env.LATENCY_MS ?? 0);
const cacheRules = readCacheRules(join(root, "_headers"));

/** The Cache-Control rules of a Cloudflare _headers file: a path pattern with at most one splat. */
function readCacheRules(path: string): { pattern: RegExp; value: string }[] {
  if (!existsSync(path)) return [];
  const rules: { pattern: RegExp; value: string }[] = [];
  let pattern: RegExp | undefined;
  for (const line of readFileSync(path, "utf8").split("\n")) {
    if (!line.trim() || line.startsWith("#")) continue;
    if (!/^\s/.test(line)) {
      pattern = new RegExp(`^${line.trim().split("*").map(part => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`);
      continue;
    }
    const header = /^\s+cache-control:\s*(.+)$/i.exec(line);
    if (header && pattern) rules.push({ pattern, value: header[1]!.trim() });
  }
  return rules;
}

/** Cloudflare joins the values of every matching rule with a comma. */
function cacheControl(pathname: string): string {
  const values = cacheRules.filter(rule => rule.pattern.test(pathname)).map(rule => rule.value);
  return values.length ? values.join(", ") : pathname.endsWith(".html") ? "no-store" : "no-cache";
}

type Representation = { encoding: Encoding; file: ReturnType<typeof Bun.file> };


async function wasmResponse(path: string, acceptEncoding: string | null, headers: Record<string, string>): Promise<Response> {
  headers["vary"] = "Accept-Encoding";
  const preference = acceptedEncodings(acceptEncoding);
  if (!preference) return new Response("invalid Accept-Encoding", { status: 400, headers });
  const available = new Map<Encoding, Representation>();
  const variants: { encoding: Encoding; suffix: string }[] = [
    { encoding: "br", suffix: ".br" }, { encoding: "gzip", suffix: ".gz" }, { encoding: "identity", suffix: "" },
  ];
  for (const { encoding, suffix } of variants) {
    const file = Bun.file(path + suffix);
    if (await file.exists()) available.set(encoding, { encoding, file });
  }
  const identity = available.get("identity") ?? available.get("gzip") ?? available.get("br");
  if (!identity) return new Response("not found", { status: 404, headers: { ...headers, "cache-control": "no-store" } });
  available.set("identity", identity);
  headers["content-type"] = "application/wasm";
  for (const encoding of preference) {
    const source = available.get(encoding);
    if (source) return wasmRepresentation(encoding, source, available.get("gzip"), headers);
  }
  return new Response(null, { status: 406, headers });
}

async function wasmRepresentation(encoding: Encoding, source: Representation, gzip: Representation | undefined, headers: Record<string, string>): Promise<Response> {
  if (encoding === "identity" && source.encoding !== "identity") {
    const bytes = new Uint8Array(await source.file.arrayBuffer());
    const body = source.encoding === "gzip" ? Bun.gunzipSync(bytes) : brotliDecompressSync(bytes);
    return new Response(body, { headers });
  }
  if (encoding === "identity") return new Response(source.file, { headers });
  headers["content-encoding"] = encoding;
  const decoded = gzip?.encoding === "gzip" ? await gzipLength(gzip.file) : undefined;
  if (decoded !== undefined) headers["x-uncompressed-length"] = String(decoded);
  return new Response(source.file, { headers });
}

/**
 * The gzip trailer's uncompressed size (mod 2^32), for the progress bar. It is optional, so a
 * truncated or unreadable twin only drops the header instead of failing the response.
 */
async function gzipLength(file: ReturnType<typeof Bun.file>): Promise<number | undefined> {
  try {
    if (file.size < 18) return undefined;
    return new DataView(await file.slice(file.size - 4).arrayBuffer()).getUint32(0, true);
  } catch {
    return undefined;
  }
}

const tls = tlsFiles(process.env.TLS_CERT, process.env.TLS_KEY);

/** HTTPS needs both files; one alone would silently serve plain HTTP, so it is refused. */
function tlsFiles(cert: string | undefined, key: string | undefined) {
  if (!cert && !key) return undefined;
  if (!cert || !key) throw new Error("TLS_CERT and TLS_KEY must be set together");
  return { cert: Bun.file(cert), key: Bun.file(key) };
}
const server = Bun.serve({
  port,
  tls,
  hostname: process.env.HOST ?? "127.0.0.1",
  idleTimeout: 60,
  async fetch(req, server) {
    if (!process.env.BUN_WASM_NAVIGATION_LOG) return serve(req, server);
    const record = navigationServerLog(req);
    try {
      const response = await serve(req, server);
      record("response-return", { status: response.status });
      return response;
    } catch (error) {
      record("handler-error", String(error));
      throw error;
    }
  },
});

/** The preview host's part of this server: same port, told apart by the Host name alone. */
function previewOrigin(req: Request, server: { url: URL }): Promise<Response> | null {
  const { protocol, port: bound } = server.url;
  // PREVIEW_PUBLIC_PORT is the port browsers use when something in front maps it to this server's own.
  const reached = process.env.PREVIEW_PUBLIC_PORT || bound;
  const authority = reached ? `:${reached}` : "";
  const ideHosts = ["localhost", "127.0.0.1"].concat(process.env.PREVIEW_IDE_HOSTS?.split(",").filter(Boolean) ?? []);
  return handlePreviewOriginRequest(req, {
    domain: `${process.env.PREVIEW_ORIGIN_HOST || "localhost"}${authority}`,
    scheme: protocol === "https:" ? "https" : "http",
    ideOrigins: ideHosts.map(host => new URL(`${protocol}//${host}${authority}`).origin),
    asset: name => Bun.file(join(root, "__preview-origin", name)).text(),
  });
}

async function serve(req: Request, server: { url: URL }): Promise<Response> {
  const url = new URL(req.url);
  const preview = previewOrigin(req, server);
  if (preview) return preview;
  if (latency > 0) await Bun.sleep(latency);
  let path = normalize(decodeURIComponent(url.pathname)).replace(/^(\.\.[/\\])+/, "");
  if (path.endsWith("/")) path += "index.html";
  const headers: Record<string, string> = { "cache-control": cacheControl(url.pathname), ...runnerHeaders(path, url.origin) };
  if (isolate) {
    headers["cross-origin-opener-policy"] = "same-origin";
    headers["cross-origin-embedder-policy"] = "require-corp";
  }
  if (path.endsWith(".wasm")) return wasmResponse(join(root, path), req.headers.get("accept-encoding"), headers);
  const file = Bun.file(join(root, path));
  if (!(await file.exists())) return new Response("not found", { status: 404, headers: { "cache-control": "no-store" } });
  return new Response(file, { headers });
}
navigationServerListening(server.url);
console.log(`serving ${root} at ${server.url} (${isolate ? "cross-origin isolated" : "not isolated"})`);

for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.once(signal, () => { void server.stop(true).then(() => process.exit(0)); });

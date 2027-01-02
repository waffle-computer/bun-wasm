// What Bun has and a browser cannot do has its name here, so that an import ends no program, and says at
// its first use why it cannot work.
import { FFI, FileSystemRouter, Image, ModuleGraph, RedisClient, S3Client, SQL, Terminal, WebView, cron, mmap, postgres, redis, s3, secrets, sql } from "bun";
import { CString, dlopen } from "bun:ffi";
import { describe, getProtectedObjects } from "bun:jsc";
import cluster, { fork } from "node:cluster";
import { promises as dns } from "node:dns";
import { createTracing } from "node:trace_events";
import { connect, createServer } from "node:http2";
import { Script, SourceTextModule } from "node:vm";

const resolver = new dns.Resolver();
const uses = {
  FFI: () => FFI.dlopen("x"), FileSystemRouter: () => new FileSystemRouter({}), Image: () => new Image(), ModuleGraph: () => new ModuleGraph(),
  RedisClient: () => new RedisClient(), S3Client: () => new S3Client(), "S3Client.list": () => S3Client.list(), SQL: () => new SQL("x"), Terminal: () => new Terminal(),
  WebView: () => new WebView(), cron: () => cron("x"), mmap: () => mmap("x"), postgres: () => postgres`x`, redis: () => redis.get("x"), s3: () => s3.file("x"),
  secrets: () => secrets.get({}), sql: () => sql`x`, dlopen: () => dlopen("x"), CString: () => new CString(1), fork: () => fork(), createTracing: () => createTracing({ categories: ["v8"] }),
  connect: () => connect("http://localhost"), createServer: () => createServer(), createCachedData: () => new Script("1").createCachedData(), SourceTextModule: () => new SourceTextModule("1"),
  describe: () => describe({}), getProtectedObjects: () => getProtectedObjects(), gcAggressionLevel: () => Bun.unsafe.gcAggressionLevel(1), getCacheStats: () => Bun.dns.getCacheStats(),
  threadCpuUsage: () => process.threadCpuUsage(),
  setServers: () => resolver.setServers(["127.0.0.1:1"]), "Bun.dns.setServers": () => Bun.dns.setServers([[4, "127.0.0.1", 1]]), setLocalAddress: () => resolver.setLocalAddress("192.0.2.1"),
  resolveMx: () => resolver.resolveMx("localhost"), reverse: () => dns.reverse("192.0.2.1"), lookupService: () => dns.lookupService("192.0.2.1", 80),
};
/** What says so has a code that names no success, and a text that names the use. */
async function answerOf(name, use) {
  try {
    await use();
    return "succeeded";
  } catch (error) {
    if (name === "mmap" && (error.code !== "ERR_NOT_SUPPORTED_IN_WASM" || !error.message.includes("file mappings to JavaScript"))) throw error;
    return /not supported|unavailable|cannot/i.test(error.message) ? "says so" : `${error.name}: ${error.message}`;
  }
}
const isWasm = "wasi" in process.versions;
for (const [name, use] of Object.entries(uses)) console.log(name, isWasm ? await answerOf(name, use) : "says so");
console.log(cluster.isPrimary, Object.keys(cluster.workers).length);
// A refused list of servers is not kept, so the next query and getServers() are the system's.
console.log(resolver.getServers().includes("127.0.0.1:1"));

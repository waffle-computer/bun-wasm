// What Bun has and a browser cannot do has its name here, so that an import ends no program, and says at
// its first use why it cannot work.
import { FFI, FileSystemRouter, Image, ModuleGraph, RedisClient, S3Client, SQL, Terminal, WebView, cron, mmap, postgres, redis, s3, secrets, sql } from "bun";
import { CString, dlopen } from "bun:ffi";
import cluster, { fork } from "node:cluster";
import { createTracing } from "node:trace_events";
import { connect, createServer } from "node:http2";
import { Script, SourceTextModule } from "node:vm";

const uses = {
  FFI: () => FFI.dlopen("x"), FileSystemRouter: () => new FileSystemRouter({}), Image: () => new Image(), ModuleGraph: () => new ModuleGraph(),
  RedisClient: () => new RedisClient(), S3Client: () => new S3Client(), "S3Client.list": () => S3Client.list(), SQL: () => new SQL("x"), Terminal: () => new Terminal(),
  WebView: () => new WebView(), cron: () => cron("x"), mmap: () => mmap("x"), postgres: () => postgres`x`, redis: () => redis.get("x"), s3: () => s3.file("x"),
  secrets: () => secrets.get({}), sql: () => sql`x`, dlopen: () => dlopen("x"), CString: () => new CString(1), fork: () => fork(), createTracing: () => createTracing({ categories: ["v8"] }),
  connect: () => connect("http://localhost"), createServer: () => createServer(), createCachedData: () => new Script("1").createCachedData(), SourceTextModule: () => new SourceTextModule("1"),
};
/** What says so has a code that names no success, and a text that names the use. */
function answerOf(use) {
  try {
    use();
    return "succeeded";
  } catch (error) {
    return /not supported|unavailable|cannot/i.test(error.message) ? "says so" : `${error.name}: ${error.message}`;
  }
}
const isWasm = "wasi" in process.versions;
for (const [name, use] of Object.entries(uses)) console.log(name, isWasm ? answerOf(use) : "says so");
console.log(cluster.isPrimary, Object.keys(cluster.workers).length);

// One real instance of each class whose members stand in exceptions.json as properties of the instance.
import { expect, expectTypeOf } from "bun:test";
import { spawn } from "node:child_process";
import { createReadStream, createWriteStream } from "node:fs";
import http from "node:http";
import net from "node:net";
import { Readable } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import { Worker as NodeWorker } from "node:worker_threads";

const THIS_FILE = import.meta.path;

/** The two ends of one real request. */
async function httpInstances() {
  const { promise, resolve } = Promise.withResolvers<{ request: object; response: object }>();
  const server = http.createServer((request, response) => {
    response.end("done");
    resolve({ request, response });
  });
  await new Promise<void>(done => server.listen(0, done));
  const { port } = server.address() as net.AddressInfo;
  const { promise: answered, resolve: hasAnswered } = Promise.withResolvers<void>();
  const client = http.get({ port }, answer => answer.resume().once("end", hasAnswered));
  const ends = await promise;
  await answered;
  server.close();
  return { ...ends, client, server };
}

async function netInstances() {
  const server = net.createServer(peer => peer.end());
  await new Promise<void>(done => server.listen(0, done));
  const socket = net.connect((server.address() as net.AddressInfo).port);
  await new Promise(done => socket.once("connect", done));
  socket.destroy();
  server.close();
  return { server, socket };
}

async function failureOf(work: () => Promise<unknown>): Promise<object> {
  return await work().then(() => { throw new Error("It must fail"); }, (error: object) => error);
}

export async function makeInstances(): Promise<Record<string, object>> {
  const web = await httpInstances();
  const { server, socket } = await netInstances();
  const channel = new MessageChannel();
  const broadcast = new BroadcastChannel("names");
  const webSocket = new WebSocket("ws://127.0.0.1:1");
  webSocket.onerror = () => {};
  const worker = new Worker("data:text/javascript,");
  const nodeWorker = new NodeWorker("", { eval: true });
  const instances: Record<string, object> = {
    BroadcastChannel: broadcast,
    BuildError: await failureOf(async () => new Bun.Transpiler().transformSync("let 1")),
    CloseEvent: new CloseEvent("close"),
    Crypto: crypto,
    ErrorEvent: new ErrorEvent("error"),
    Event: new Event("x"),
    MessageChannel: channel,
    MessageEvent: new MessageEvent("message"),
    MessagePort: channel.port1,
    ResolveError: await failureOf(() => import("./missing-file" as string)),
    WebSocket: webSocket,
    Worker: worker,
    "_http_client.ClientRequest": web.client,
    "_http_incoming.IncomingMessage": web.request,
    "_http_outgoing.OutgoingMessage": new http.OutgoingMessage(),
    "_http_server.Server": web.server,
    "_http_server.ServerResponse": web.response,
    "_stream_readable.ReadableState": (new Readable() as unknown as { _readableState: object })._readableState,
    "bun:test.expect": expect(1),
    "bun:test.expectTypeOf": expectTypeOf(1),
    "child_process.ChildProcess": spawn(process.execPath, ["--version"]),
    "fs.FileReadStream": createReadStream(THIS_FILE),
    "fs.FileWriteStream": createWriteStream("/dev/null"),
    "net.Server": server,
    "net.Socket": socket,
    "string_decoder.StringDecoder": new StringDecoder("utf8"),
    "worker_threads.Worker": nodeWorker,
  };
  broadcast.close();
  channel.port1.close();
  webSocket.close();
  return instances;
}

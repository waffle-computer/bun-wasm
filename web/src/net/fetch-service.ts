/**
 * The page's `fetch` for programs. A browser reaches other computers only with that, so programs
 * send their requests over a Unix socket to this service: ordinary HTTP/1.1 with a whole URL as
 * the target, as to a proxy, one request for each connection. `docs/network.md` has the protocol.
 */
import { MalformedRequest, readRequest, writeChunks, writeHead } from "./http-exchange.js";
import type { ExchangeRequest, HeaderList, TakeRoom } from "./http-exchange.js";
import { acceptLocal, type LocalConnection } from "./local-connections.js";
import { packageFetch, type PackageRequestKind, type PackageUrlRewriter } from "./package-fetch.js";

/** Where programs look for the service. */
export const FETCH_SOCKET = { directory: "/run/bun", name: "fetch.sock" } as const;

type PageFetch = (url: string, options: RequestInit) => Promise<Response>;

export interface FetchServiceOptions {
  /** Used instead of the page's own `fetch`. */
  readonly fetch?: PageFetch;
  /** Sends the requests of `bun install` elsewhere, for example to a proxy with CORS headers. */
  readonly rewritePackageUrl?: PackageUrlRewriter;
}

/** What requests and answers say to each other beside HTTP. Nothing of it reaches a server. */
const OwnHeader = {
  Prefix: "x-fetch-",
  Redirect: "x-fetch-redirect",
  Credentials: "x-fetch-credentials",
  Url: "x-fetch-url",
  Redirected: "x-fetch-redirected",
  Failure: "x-fetch-failure",
} as const;

const PACKAGE_CREDENTIALS = "package";
const PACKAGE_KINDS: Readonly<Record<string, PackageRequestKind | undefined>> = {
  "application/vnd.npm.install-v1+json": "metadata",
  "application/vnd.bun.install-tarball": "tarball",
};

/** The browser decides about these, or they belong to the connection between program and page. */
const NOT_FOR_FETCH = new Set([
  "accept-encoding", "connection", "content-length", "expect", "host", "keep-alive", "te",
  "transfer-encoding", "upgrade", "user-agent",
]);
/** An answer is unpacked and has a connection of its own. */
const NOT_FOR_PROGRAM = new Set(["connection", "keep-alive", "transfer-encoding"]);
const STATUSES_WITHOUT_BODY = new Set([204, 205, 304]);
const BAD_GATEWAY = 502;
const MIB = 1024 * 1024;
/** For the bodies of all requests that the browser hasn't sent yet. They are in the page's memory. */
const MOST_BODY_MIB = 256;

const RedirectMode = { Follow: "follow", Manual: "manual", Error: "error" } as const;
type RedirectMode = (typeof RedirectMode)[keyof typeof RedirectMode];

function redirectMode(value: string | undefined): RedirectMode {
  switch (value) {
    case undefined:
    case RedirectMode.Follow: return RedirectMode.Follow;
    case RedirectMode.Manual: return RedirectMode.Manual;
    case RedirectMode.Error: return RedirectMode.Error;
    default: throw new MalformedRequest(OwnHeader.Redirect);
  }
}

function header(headers: HeaderList, wanted: string): string | undefined {
  return headers.find(([name]) => name === wanted)?.[1];
}

function targetOf(request: ExchangeRequest): string {
  const target = URL.parse(request.target);
  if (target?.protocol !== "http:" && target?.protocol !== "https:") throw new MalformedRequest("its URL");
  return target.href;
}

class FetchFailure extends TypeError {
  constructor(message: string, readonly code: string) {
    super(message);
  }
}

/** The room for bodies that all requests of a service share. */
class BodyRoom {
  private free = MOST_BODY_MIB * MIB;

  /** Gives the room back when `work` has ended, however it ends. */
  async lend<T>(work: (takeRoom: TakeRoom) => Promise<T>): Promise<T> {
    let taken = 0;
    try {
      return await work(bytes => {
        if (bytes > this.free) throw new FetchFailure(`The page holds at most ${MOST_BODY_MIB} MiB of request bodies at once`, "ERR_FETCH_BODY_TOO_LARGE");
        this.free -= bytes;
        taken += bytes;
      });
    } finally {
      this.free += taken;
    }
  }
}

function hiddenRedirect(mode: RedirectMode, url: string): FetchFailure {
  const explained = "For more information, pass `verbose: true` in the second argument to fetch()";
  if (mode === RedirectMode.Error) {
    return new FetchFailure(`UnexpectedRedirect fetching "${url}". ${explained}`, "UnexpectedRedirect");
  }
  return new FetchFailure(`The browser does not say where "${url}" redirects to`, "ERR_REDIRECT_HIDDEN");
}

/** Runs one request with the page's `fetch`. */
async function runFetch(
  request: ExchangeRequest,
  options: FetchServiceOptions,
  signal: AbortSignal,
): Promise<Response> {
  const url = targetOf(request);
  const mode = redirectMode(header(request.headers, OwnHeader.Redirect));
  const headers = request.headers
    .filter(([name]) => !name.startsWith(OwnHeader.Prefix) && !NOT_FOR_FETCH.has(name));
  const init: RequestInit = { method: request.method, headers, body: request.body, signal };
  // Called on its own: the browser's `fetch` refuses to be a method of anything else.
  const pageFetch = options.fetch ?? ((input, given) => fetch(input, given));
  if (header(request.headers, OwnHeader.Credentials) === PACKAGE_CREDENTIALS) {
    return fetchPackage(url, init, pageFetch, options.rewritePackageUrl);
  }
  // A refused redirect has the same error as a refused connection, so look at it instead.
  const redirect = mode === RedirectMode.Error ? RedirectMode.Manual : mode;
  const response = await pageFetch(url, { ...init, redirect });
  if (response.type === "opaqueredirect") throw hiddenRedirect(mode, url);
  return response;
}

function fetchPackage(
  url: string,
  init: RequestInit,
  pageFetch: PageFetch,
  rewriteUrl: PackageUrlRewriter | undefined,
): Promise<Response> {
  const accept = new Headers(init.headers).get("accept")?.split(";", 1)[0]?.trim() ?? "";
  const kind = PACKAGE_KINDS[accept];
  return packageFetch(url, init, pageFetch, rewriteUrl && kind && { kind, rewriteUrl });
}

/** A failure as ASCII, because a header holds no other text. */
function failureHeader(error: unknown): string {
  const { name = "TypeError", message = String(error), code } = error instanceof Error
    ? { name: error.name, message: error.message, code: "code" in error ? error.code : undefined }
    : {};
  const failure = { name, message, code: typeof code === "string" ? code : undefined };
  return JSON.stringify(failure).replace(/[^\x20-\x7e]/g, char => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

/** What is left to know of a request that has an answer. Its body can go. */
type Asked = Pick<ExchangeRequest, "method" | "target">;

function answerHeaders(request: Asked, response: Response): HeaderList {
  const headers: HeaderList = Array.from(response.headers)
    .filter(([name]) => !name.startsWith(OwnHeader.Prefix) && !NOT_FOR_PROGRAM.has(name));
  if (response.url && response.url !== request.target) headers.push([OwnHeader.Url, response.url]);
  if (response.redirected) headers.push([OwnHeader.Redirected, "1"]);
  return headers;
}

async function sendAnswer(connection: LocalConnection, request: Asked, response: Response): Promise<void> {
  const { status, statusText } = response;
  const headers = answerHeaders(request, response);
  const hasNoBody = request.method === "HEAD" || STATUSES_WITHOUT_BODY.has(status);
  if (!hasNoBody) headers.push(["transfer-encoding", "chunked"]);
  await writeHead(connection, { status, statusText, headers });
  if (hasNoBody) return;
  const body = response.body?.getReader();
  try {
    await writeChunks(connection, body);
  } finally {
    // Nothing is left to cancel after the end, and a program that is gone needs no more.
    await body?.cancel().catch(() => {});
  }
}

function sendFailure(connection: LocalConnection, error: unknown): Promise<void> {
  const headers = [[OwnHeader.Failure, failureHeader(error)], ["content-length", "0"]] as const;
  return writeHead(connection, { status: BAD_GATEWAY, statusText: "Bad Gateway", headers });
}

/** A program sends nothing behind its request, so whatever comes next says that it is gone. */
function untilGone(connection: LocalConnection): AbortSignal {
  const controller = new AbortController();
  const gone = () => controller.abort();
  connection.read().then(gone, gone);
  return controller.signal;
}

/** Resolves with what sends the answer, once its head is there. */
async function prepareAnswer(
  connection: LocalConnection,
  options: FetchServiceOptions,
  takeRoom: TakeRoom,
): Promise<() => Promise<void>> {
  const request = await readRequest(connection, takeRoom);
  const asked: Asked = { method: request.method, target: request.target };
  const response = await runFetch(request, options, untilGone(connection));
  return () => sendAnswer(connection, asked, response);
}

async function answer(connection: LocalConnection, options: FetchServiceOptions, room: BodyRoom): Promise<void> {
  const failed = (error: unknown) => () => sendFailure(connection, error);
  const send = await room.lend(takeRoom => prepareAnswer(connection, options, takeRoom)).catch(failed);
  await send();
}

/** Answers the programs that connect to `port`, until the returned function is called. */
export function serveFetches(port: MessagePort, options: FetchServiceOptions = {}): () => void {
  const room = new BodyRoom();
  return acceptLocal(port, connection => {
    // A failure stands in the answer. After its head, the program sees that the body stops.
    void answer(connection, options, room).catch(() => {}).finally(() => connection.close());
  });
}

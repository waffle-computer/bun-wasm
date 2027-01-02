/**
 * One HTTP/1.1 request from a connection, and its answer. Any program can connect, so whatever
 * does not follow the protocol is refused.
 */
import { MOST_BYTES, type LocalConnection } from "./local-connections.js";

export type HeaderList = [name: string, value: string][];

export interface ExchangeRequest {
  readonly method: string;
  readonly target: string;
  readonly headers: HeaderList;
  readonly body: Uint8Array<ArrayBuffer> | undefined;
}

export interface ExchangeHead {
  readonly status: number;
  readonly statusText: string;
  readonly headers: Iterable<readonly [name: string, value: string]>;
}

/** Throws when there is no room for so many bytes more of a body. */
export type TakeRoom = (bytes: number) => void;

/** The program sent something that is no request. */
export class MalformedRequest extends Error {
  constructor(what: string) {
    super(`Malformed request: ${what}`);
    this.name = "MalformedRequest";
  }
}

const MOST_HEAD_BYTES = 1024 * 1024;
const MOST_LINE_BYTES = 8 * 1024;
const LINE_END = "\r\n";
const HEAD_END = "\r\n\r\n";
const LINE_END_BYTES = LINE_END.length;
/** Room in a message for a chunk's size and its two line ends. */
const CHUNK_FRAME_BYTES = 16;

const REQUEST_LINE = /^([!#$%&'*+.^_`|~0-9A-Za-z-]+) (\S+) HTTP\/1\.1$/;
const HEADER_LINE = /^([!#$%&'*+.^_`|~0-9A-Za-z-]+):[ \t]*(.*?)[ \t]*$/;
const CHUNK_SIZE = /^([0-9a-fA-F]{1,13})(?:[ \t]*;.*)?$/;
const CONTENT_LENGTH = /^\d{1,15}$/;

/** One character for each byte, which is how the web reads and writes headers. */
export function latin1(bytes: Uint8Array): string {
  const most = 8 * 1024;
  let text = "";
  for (let at = 0; at < bytes.length; at += most) text += String.fromCharCode(...bytes.subarray(at, at + most));
  return text;
}

export function latin1Bytes(text: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(text, char => char.charCodeAt(0));
}

function indexOf(bytes: Uint8Array, mark: string, from: number): number {
  const first = mark.charCodeAt(0);
  for (let at = bytes.indexOf(first, from); at !== -1; at = bytes.indexOf(first, at + 1)) {
    if (at + mark.length > bytes.length) return -1;
    if (latin1(bytes.subarray(at, at + mark.length)) === mark) return at;
  }
  return -1;
}

function join(pieces: readonly Uint8Array[]): Uint8Array<ArrayBuffer> {
  const whole = new Uint8Array(pieces.reduce((bytes, piece) => bytes + piece.byteLength, 0));
  let at = 0;
  for (const piece of pieces) {
    whole.set(piece, at);
    at += piece.byteLength;
  }
  return whole;
}

/** What a program sent, read up to a mark or by the count. */
class Input {
  private held: Uint8Array = new Uint8Array(0);

  constructor(private readonly connection: LocalConnection) {}

  private async more(): Promise<Uint8Array> {
    const bytes = await this.connection.read();
    if (!bytes) throw new MalformedRequest("it ends too early");
    return bytes;
  }

  /** The text before `mark`, which is dropped. */
  async until(mark: string, most: number): Promise<string> {
    let searched = 0;
    for (;;) {
      const end = indexOf(this.held, mark, searched);
      if (end !== -1) {
        const text = latin1(this.held.subarray(0, end));
        this.held = this.held.subarray(end + mark.length);
        return text;
      }
      if (this.held.byteLength > most) throw new MalformedRequest("a line or head is too long");
      searched = Math.max(0, this.held.byteLength - mark.length + 1);
      this.held = join([this.held, await this.more()]);
    }
  }

  async exactly(count: number): Promise<Uint8Array<ArrayBuffer>> {
    const whole = new Uint8Array(count);
    for (let at = 0; at < count;) {
      if (this.held.byteLength === 0) this.held = await this.more();
      const piece = this.held.subarray(0, count - at);
      whole.set(piece, at);
      this.held = this.held.subarray(piece.byteLength);
      at += piece.byteLength;
    }
    return whole;
  }
}

function parseHeader(line: string): [string, string] {
  const [, name, value] = HEADER_LINE.exec(line) ?? [];
  if (name === undefined || value === undefined) throw new MalformedRequest("a header");
  return [name.toLowerCase(), value];
}

async function readChunked(input: Input, takeRoom: TakeRoom): Promise<Uint8Array<ArrayBuffer>> {
  const chunks = [];
  for (;;) {
    const digits = CHUNK_SIZE.exec(await input.until(LINE_END, MOST_LINE_BYTES))?.[1];
    if (digits === undefined) throw new MalformedRequest("the size of a chunk");
    const size = Number.parseInt(digits, 16);
    if (size === 0) break;
    takeRoom(size);
    chunks.push(await input.exactly(size));
    if (latin1(await input.exactly(LINE_END_BYTES)) !== LINE_END) throw new MalformedRequest("the end of a chunk");
  }
  while (await input.until(LINE_END, MOST_LINE_BYTES) !== "") {
    // Nobody asks for what stands behind the last chunk.
  }
  return join(chunks);
}

async function readBody(
  input: Input,
  headers: HeaderList,
  takeRoom: TakeRoom,
): Promise<Uint8Array<ArrayBuffer> | undefined> {
  const values = (wanted: string) => headers.filter(([name]) => name === wanted).map(([, value]) => value);
  const [coding, ...codings] = values("transfer-encoding");
  const [length, ...lengths] = values("content-length");
  if (coding !== undefined) {
    if (length !== undefined || codings.length > 0 || coding.toLowerCase() !== "chunked") {
      throw new MalformedRequest("how its body is sent");
    }
    return readChunked(input, takeRoom);
  }
  if (length === undefined) return undefined;
  if (!CONTENT_LENGTH.test(length) || lengths.some(other => other !== length)) {
    throw new MalformedRequest("the length of its body");
  }
  takeRoom(Number(length));
  return input.exactly(Number(length));
}

/** Reads a request with all of its body. `takeRoom` hears of each part of it before anything is held. */
export async function readRequest(connection: LocalConnection, takeRoom: TakeRoom): Promise<ExchangeRequest> {
  const input = new Input(connection);
  const [first = "", ...lines] = (await input.until(HEAD_END, MOST_HEAD_BYTES)).split(LINE_END);
  const [, method, target] = REQUEST_LINE.exec(first) ?? [];
  if (method === undefined || target === undefined) throw new MalformedRequest("its first line");
  const headers = lines.map(parseHeader);
  return { method, target, headers, body: await readBody(input, headers, takeRoom) };
}

/** Text that can stand in a head without ending its line. */
function oneLine(text: string): string {
  return text.replace(/[^\t\x20-\x7e\x80-\xff]/g, " ");
}

export function writeHead(connection: LocalConnection, head: ExchangeHead): Promise<void> {
  const headers = Array.from(head.headers, ([name, value]) => `${name}: ${oneLine(value)}`);
  const lines = [`HTTP/1.1 ${head.status} ${oneLine(head.statusText)}`].concat(headers);
  return connection.write(latin1Bytes(lines.join(LINE_END) + HEAD_END));
}

async function writePieces(connection: LocalConnection, bytes: Uint8Array): Promise<void> {
  const most = MOST_BYTES - CHUNK_FRAME_BYTES;
  for (let at = 0; at < bytes.byteLength; at += most) {
    const piece = bytes.subarray(at, at + most);
    const size = latin1Bytes(piece.byteLength.toString(16) + LINE_END);
    await connection.write(join([size, piece, latin1Bytes(LINE_END)]));
  }
}

/** Sends a body in chunks. Without the last, empty one the program knows that some is missing. */
export async function writeChunks(
  connection: LocalConnection,
  body: ReadableStreamDefaultReader<Uint8Array> | undefined,
): Promise<void> {
  for (;;) {
    const next = await body?.read();
    if (!next || next.done) break;
    await writePieces(connection, next.value);
  }
  await connection.write(latin1Bytes(`0${HEAD_END}`));
}

/**
 * Stands in for a model, in the format of the Gemini API. It asks for a command, then for an edit, and then
 * says that it is done. What it prints says what the program has sent, one line for each request.
 */
const PORT = 48304;
const KEY = "not-a-secret";
const PATH = "/v1beta/models/gemini-2.5-flash:streamGenerateContent";
const STREAM = { "content-type": "text/event-stream" };
/** Between two pieces of an answer, so that they come one by one. */
const PIECE_MS = 20;
const COMMAND = 'bun greeting.ts | sed "w said.txt"; [ -t 0 ] || echo "no terminal" >&2; exit 3';

interface Part { readonly text?: string; readonly functionResponse?: { readonly name: string; readonly response: unknown } }
interface Asked { readonly contents: readonly { readonly role: string; readonly parts: readonly Part[] }[]; readonly tools: readonly { readonly functionDeclarations: readonly { readonly name: string }[] }[] }
interface Answer { readonly text: string; readonly call?: { readonly name: string; readonly args: unknown } }

function expect(text: string, ...parts: readonly string[]): void {
  for (const part of parts) if (!text.includes(part)) throw new Error(`${JSON.stringify(part)} is not in ${JSON.stringify(text)}`);
}

/** One for each request of the session: what has to be in the last message, and what comes back. */
const TURNS: readonly { readonly parts: readonly string[]; readonly answer: Answer }[] = [
  { parts: ["Change the greeting"], answer: { text: "First I run the program.", call: { name: "run_shell_command", args: { command: COMMAND, description: "Runs it" } } } },
  {
    parts: ["run_shell_command", "Hello from Bun", "no terminal", "Exit Code: 3"],
    answer: { text: "Now I change it.", call: { name: "replace", args: { file_path: "greeting.ts", instruction: "Change the name", old_string: "Hello from Bun", new_string: "Hello from Gemini" } } },
  },
  { parts: ["replace", "Successfully modified file"], answer: { text: "The greeting has changed. All done." } },
];

function answerTo(request: Request, asked: Asked): Answer {
  const said = asked.contents.filter(({ role }) => role === "model").length;
  const turn = TURNS[said];
  if (!turn) throw new Error(`there is no answer ${said + 1}`);
  expect(JSON.stringify(asked.contents.at(-1)), ...turn.parts);
  expect(request.headers.get("x-goog-api-key") ?? "", KEY);
  expect(asked.tools.flatMap(tool => tool.functionDeclarations.map(({ name }) => name)).join(" "), "run_shell_command", "replace");
  console.log(`answer ${said + 1}`);
  return turn.answer;
}

async function* eventsOf({ text, call }: Answer): AsyncGenerator<string> {
  const event = (part: object, more: object = {}): string =>
    `data: ${JSON.stringify({ candidates: [{ index: 0, content: { role: "model", parts: [part] }, ...more }], usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 10, totalTokenCount: 110 }, modelVersion: "gemini-2.5-flash" })}\r\n\r\n`;
  for (const word of text.split(/(?= )/)) {
    await Bun.sleep(PIECE_MS);
    yield event({ text: word });
  }
  if (call) yield event({ functionCall: call });
  yield event({ text: "" }, { finishReason: "STOP" });
}

const encoder = new TextEncoder();
const streamOf = (answer: Answer): ReadableStream<Uint8Array> => new ReadableStream({
  async start(stream) {
    for await (const event of eventsOf(answer)) stream.enqueue(encoder.encode(event));
    stream.close();
  },
});

Bun.serve({
  port: PORT,
  hostname: "127.0.0.1",
  async fetch(request) {
    if (new URL(request.url).pathname !== PATH) return new Response(null, { status: 404 });
    try {
      return new Response(streamOf(answerTo(request, await request.json() as Asked)), { headers: STREAM });
    } catch (error) {
      console.log(`unexpected: ${String(error)}`);
      return Response.json({ error: { code: 400, message: String(error), status: "INVALID_ARGUMENT" } }, { status: 400 });
    }
  },
});
console.log("listening");

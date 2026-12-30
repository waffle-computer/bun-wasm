/**
 * Stands in for a model, in the format of OpenAI's chat completions. It asks for a command, then for an edit, and then
 * says that it is done. What it prints says what Pi has sent, one line for each request.
 */
const PORT = 48127;
const KEY = "Bearer not-a-secret";
const STREAM = { "content-type": "text/event-stream" };
/** Between two pieces of an answer, so that they come one by one. */
const PIECE_MS = 20;
/** Pi shows only the last lines of a longer output. */
const COMMAND = 'bun greeting.ts | sed "w said.txt"; [ -t 0 ] || echo "no terminal" >&2; exit 3';

interface Message { readonly role: string; readonly content: string | readonly { readonly type: string; readonly text?: string }[] | null }
interface Asked { readonly model: string; readonly stream: boolean; readonly messages: readonly Message[]; readonly tools: readonly { readonly function: { readonly name: string } }[] }
interface Answer { readonly text: string; readonly call?: { readonly name: string; readonly input: unknown } }

function textOf({ content }: Message): string {
  if (content === null || typeof content === "string") return content ?? "";
  return content.map(({ text = "" }) => text).join("");
}
function expect(text: string, ...parts: readonly string[]): void {
  for (const part of parts) if (!text.includes(part)) throw new Error(`${JSON.stringify(part)} is not in ${JSON.stringify(text)}`);
}

/** One for each request of the session: what has to be in the last message, and what comes back. */
const TURNS: readonly { readonly role: string; readonly parts: readonly string[]; readonly answer: Answer }[] = [
  { role: "user", parts: ["Change the greeting"], answer: { text: "First I run the program.", call: { name: "bash", input: { command: COMMAND } } } },
  {
    role: "tool",
    parts: ["Hello from Bun", "no terminal", "exited with code 3"],
    answer: { text: "Now I change it.", call: { name: "edit", input: { path: "greeting.ts", edits: [{ oldText: "Hello from Bun", newText: "Hello from Pi" }] } } },
  },
  { role: "tool", parts: ["Successfully replaced 1 block(s) in greeting.ts"], answer: { text: "The greeting has changed. All done." } },
];

function answerTo(request: Request, asked: Asked): Answer {
  const said = asked.messages.filter(({ role }) => role === "assistant").length;
  const turn = TURNS[said];
  const last = asked.messages.at(-1);
  if (!turn || last?.role !== turn.role) throw new Error(`request ${said + 1} ends with a message of ${last?.role}`);
  expect(textOf(last), ...turn.parts);
  expect(request.headers.get("authorization") ?? "", KEY);
  expect(asked.model, "three-answers");
  expect(asked.tools.map(tool => tool.function.name).join(" "), "bash", "edit");
  if (!asked.stream) throw new Error("no stream was asked for");
  console.log(`answer ${said + 1}`);
  return turn.answer;
}

/** The pieces that a model would send: words, and the input of the tool cut in two. */
function piecesOf({ text, call }: Answer): object[] {
  const pieces: object[] = text.split(/(?= )/).map(content => ({ content }));
  if (!call) return pieces;
  const input = JSON.stringify(call.input);
  const middle = input.length >> 1;
  return pieces.concat(
    { tool_calls: [{ index: 0, id: `call_${call.name}`, type: "function", function: { name: call.name, arguments: input.slice(0, middle) } }] },
    { tool_calls: [{ index: 0, function: { arguments: input.slice(middle) } }] },
  );
}

async function* eventsOf(answer: Answer): AsyncGenerator<string> {
  const event = (choice: object, more: object = {}): string =>
    `data: ${JSON.stringify({ id: "answer", object: "chat.completion.chunk", created: 0, model: "three-answers", choices: [{ index: 0, finish_reason: null, ...choice }], ...more })}\n\n`;
  yield event({ delta: { role: "assistant" } });
  for (const delta of piecesOf(answer)) {
    await Bun.sleep(PIECE_MS);
    yield event({ delta });
  }
  yield event({ delta: {}, finish_reason: answer.call ? "tool_calls" : "stop" }, { usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 } });
  yield "data: [DONE]\n\n";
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
    if (new URL(request.url).pathname !== "/v1/chat/completions") return new Response(null, { status: 404 });
    try {
      return new Response(streamOf(answerTo(request, await request.json() as Asked)), { headers: STREAM });
    } catch (error) {
      console.log(`unexpected: ${String(error)}`);
      return Response.json({ error: { message: String(error) } }, { status: 400 });
    }
  },
});
console.log("listening");

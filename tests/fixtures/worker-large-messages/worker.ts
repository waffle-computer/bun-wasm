import { parentPort } from "node:worker_threads";
import { bytesOf, isWhole, type Reply, type Task } from "./bytes.ts";

const port = parentPort!;
const send = (reply: Reply) => port.postMessage(reply);

function sendBytes(size: number) {
  const { buffer } = bytesOf(size);
  try { port.postMessage({ value: buffer } satisfies Reply, [buffer]); }
  catch (error) { send({ refusal: `${(error as Error).name}, kept ${buffer.byteLength === size}` }); }
}

port.on("message", ({ value, wanted }: Task) => {
  if (wanted !== undefined) sendBytes(wanted);
  else if (value instanceof ArrayBuffer) send({ isWhole: isWhole(value, value.byteLength) });
  else send({ value });
});

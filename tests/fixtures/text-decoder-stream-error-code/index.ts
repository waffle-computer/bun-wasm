// What the error of a fatal decoder stream says, for a chunk that can't be decoded and for one that
// ends too early.
async function failure(bytes: number[]): Promise<unknown> {
  const stream = new TextDecoderStream("utf-8", { fatal: true });
  const reading = stream.readable.getReader().read().catch(() => undefined);
  const writer = stream.writable.getWriter();
  writer.closed.catch(() => undefined);
  try {
    await writer.write(new Uint8Array(bytes));
    await writer.close();
  } catch (error) {
    return error;
  } finally {
    await reading;
  }
}

for (const bytes of [[0xff], [0xc3]]) {
  const { name, code, message } = await failure(bytes) as TypeError & { code?: string };
  console.log(name, code, message);
}

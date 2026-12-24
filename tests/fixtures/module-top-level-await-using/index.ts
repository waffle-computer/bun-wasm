// `await using` at the top of a module: disposed at the end of the module, or of the block or turn of the loop.
const resource = (name: string) => ({ name, async [Symbol.asyncDispose]() { await null; console.log(`~${name}`); } });
const sync = (name: string) => ({ name, [Symbol.dispose]() { console.log(`~${name}`); } });
await using first = resource("first");
await using second = resource("second");
console.log(first.name, second.name);
{
  await using inner = resource("inner");
  using also = sync("also");
  console.log("in a block:", inner.name, also.name);
}
for (await using one of [resource("one"), resource("two")]) console.log("in a loop:", one.name);
try {
  await using failing = { async [Symbol.asyncDispose]() { throw new Error("dispose"); } };
  throw new Error("body");
} catch (error) {
  if (!(error instanceof SuppressedError)) throw error;
  console.log(error.name, error.error.message, error.suppressed.message);
}
